# Queria Semantic

`@queria-io/semantic` は FDL の列宣言とキーの値から、Queria Viz の文書に渡す `relations` と、判断を保留した理由を返す。ESM と TypeScript 型定義を同梱。実行時の依存はゼロ。試作段階のため npm 公開は無効にしている。

FDL はバージョンと列の宣言を管理し、Queria Ontology は対象・識別子・形式と関係を定義する。特定の分析で使う表、列の役割、コードの時点、集計の指定を合わせたものをセマンティックモデルと呼ぶ。Queria Semantic はそのモデルを解釈し、Queria Viz に渡せる設定を作る。

現在の実装は FDL の依存ロックから定義を自動取得しない。同梱した定義を使うか、呼び出し側で依存先のバージョンと照合した定義を `loadOntology` に渡す。JSON の `version` はファイル形式のバージョンであり、コードの適用時点は列の `codeVersion` で指定する。

## 最小例

```js
import { readTable, dimension, compileRelations } from '@queria-io/semantic'

const areas = readTable({
  name: 'areas',
  columns: [{ name: 'prefecture_code', rdfType: 'https://queria.io/ns#jp.prefecture' }]
}, [{ prefecture_code: '13' }, { prefecture_code: '13' }, { prefecture_code: '27' }])

const feeds = readTable({
  name: 'feeds',
  schema: { fields: [{ name: 'prefecture_code', rdfType: 'https://queria.io/ns#jp.prefecture' }] }
}, [{ prefecture_code: '27' }])

const regions = dimension(areas, 'regions', ['prefecture_code'])
const { relations, reviews } = compileRelations([areas, feeds], [regions.table])
console.log(regions.query, relations, reviews)
```

viz の文書で既に areas と feeds が定義されている場合、描画前に次の設定を足す。データ名と列名は SQL の射影後の名前にそろえる。reviews が空でも、共通の対象がない表は連動しない。期待した関係ができたことを確認する。

```js
doc.data.regions = { type: 'table', query: regions.query }
doc.relations = relations
```

`from` は明細側、`to` は親側。親の選択は明細側へ伝わる。明細のキーを選択すると、同じ親を経由してほかの明細も絞られる。親表を何にするか、どの列を分析軸にするかはアプリで選ぶ。SQL の JOIN で行を増やす処理は行わない。

## 定義の読み方

列には [Table Schema](https://datapackage.org/standard/table-schema/#rdftype) の `rdfType` でクラス URI を指定します。同梱した [Ontology](https://github.com/queria-io/ontology) の `rdfTypes` から完全一致で引きます。国だけを扱う場合は `https://schema.org/Country` も使えます。未知の URI にはアクセスせず、その列を連動のキーから除外します。外部の定義を渡す場合は、その定義に登録した URI だけが対象です。

旧形式の `entity` や `fdl:entity` と併記して異なる対象を指定するとエラーになります。名称列に `queria:form: name` が付いている場合、コードと同じ形式の値があっても結合に使いません。

- `readTable(resource, rows, options)` は FDL v2 の schema.fields / schema.primaryKey と従来の columns / primary_key を受け取る。role、unit、granularity、aggregate を読み、旧称 city、prefecture などを正規化する。options.name には文書内の別名を渡せる。
- rows には、そのバージョン・抽出条件の対象全行を渡す。キー列だけに絞ってよい。サンプルを渡した場合はサンプル内だけの検査になる。ライブラリはネットワークアクセスせず、バージョンの固定と行の取得は呼び出し側で行う。
- 識別子体系と表現形式を分ける。従来の entity と列名から都道府県、市区町村、法人等の一部を推定する。国・統計地域コードは体系を推定できても連動を保留する。form: name は名称として扱う。
- この試作用の入力では、列に identifier として jp.legal_entity_number、jp.school_code、jp.station_group_code、jp.medical_institution_code を直接指定できる。これは FDL の正式な拡張ではない。独自の識別子は options.identifiers に列名をキーとして {entity, scheme, format, pattern} を渡す。pattern は全体一致の正規表現にする。定義はアプリで信頼したものを使う。

## Queria Ontology から読み込む

0.0.2 は信頼するバージョンの ontology.json を直接渡せる。省略すると同梱した定義を使う。パターンは正規表現として使うので、出所とバージョンを固定する。

```js
import { loadOntology, readTable } from '@queria-io/semantic'
import definitions from './ontology.json' with { type: 'json' }
const registry = loadOntology(definitions)
const scheme = 'jp.local_government_code'
const code = registry.convert('13101', scheme, 'city5', 'city6') // 131016
const table = readTable({
  name: 'cities',
  columns: [{ name: 'local_government_code', rdfType: 'https://queria.io/ns#jp.city' }]
}, [{ local_government_code: code }], { ontology: registry })
```

5桁と6桁が両方ある場合は、定義された列の組で全行が一致したときだけ親と同じ形式の列を選ぶ。形式が異なる場合は `planRelation` で正規化列を追加する SQL と連動設定をまとめて生成できる。

## 連動用の SQL を生成する

```js
import { readTable, planRelation } from '@queria-io/semantic'

const facts = readTable({
  name: 'facts', columns: [{ name: 'city_code', rdfType: 'https://queria.io/ns#jp.city' }]
}, [{ city_code: '13101' }])
const cities = readTable({
  name: 'cities', primary_key: 'local_government_code',
  columns: [{ name: 'local_government_code', rdfType: 'https://queria.io/ns#jp.city' }]
}, [{ local_government_code: '131016' }])
const plan = planRelation(facts, cities, 'normalized_facts')
if ('reason' in plan) throw Error(plan.reason)
if ('projection' in plan) {
  doc.data[plan.projection.name] = { type: 'table', query: plan.projection.query }
}
doc.relations = [plan.relation]
```

元の表を残し、子グラフのデータには `plan.relation.from` を使う。形式が一致する場合は元の表を直接参照する。既存の `compileRelations` は SQL を挿入しない。入力の行には同一バージョンのキーの全組み合わせを渡す。SQL は未検査のコードを NULL にするので、データ更新時は計画も再生成する。SQL の長さは異なるコード数に応じて増える。

次の指定はこのライブラリで解釈する列の補足情報。

- `scope: ['city_code']` で複合キーに必須の列を指定する。町字のように定義側で必須の実体がある場合はその指定も検査する。
- `linkRole: 'destination'` で出発地と到着地などを区別する。列の分析上の役割を表す `role` とは別に指定する。
- `codeVersion: '2020'` はコード体系のバージョンや対象年を表す。両側を同じバージョンに固定した場合にだけバージョン・年度の保留を解除する。異なる時点を自動補正しない。
- `readTable` の第3引数に `codeLists: [{ scheme: 'iso_3166_1', format: 'alpha2', version: '2026', entries: new Map([['JP', 'japan']]) }]` を渡すと、列の codeVersion と照合して未登録の値を拒否する。alpha3 の対応表にも同じバージョンと共通 ID を指定すれば JPN と JP を変換できる。変換先が一意の英数字コードに限る。対応表は利用者が提供する。

開発時は `VOCABULARY_ROOT` に Queria Ontology の作業ディレクトリを指定し、`npm run vocabulary` で同梱の ontology.json を更新する。`npm run check:vocabulary` で元の定義と照合する。更新後は差分を確認し、npm test を実行する。

## 判断を保留する場合

`findSharedEntities` は共通する対象の種類を、`findRelatedTables` は渡された表から候補を返す。対象が共通でも、そのまま結合できるとは限らない。

| reviews の reason | 確認内容 |
|---|---|
| missing-key | 親の主キー、複合キーの不足、名称のみの列 |
| ambiguous | 本人と承継先など、同じ対象への参照が複数 |
| unsupported | 識別子体系や表現が不明 |
| incompatible | 体系・形式・対象の不一致。5桁と6桁は planRelation で正規化できる |
| invalid-value | 欠損、桁数、型、都道府県の範囲、6桁自治体コードの検査数字等 |
| version / role / unlisted | コードのバージョン・列の役割・コード表の収録範囲を確認する |
| duplicate-parent | 親のキーが一意でない。統計年などの粒度を再確認する |
| no-data / unmatched | データが空、または明細に親表にないキーがある |
| ambiguous-path | 同じ子列から複数の親への経路が競合 |

複数の法人番号がある場合は `resolveRelations(history, companies, {original: 'id'})` のように子列から親列への対応を明示する。複合キーでは全列を指定する。町字 ID 単独の親は受理しない。キー形式と値の照合は有効期間や参照先の業務上の正しさまでは保証しない。

## 集計

`resolveMetrics(table, measure, groupBy)` と `compileSQL(table, measure, groupBy)` は単一表で aggregate が明示された measure の sum、average、min、max に限定する。時間軸が指定されている表では、すべての時間軸を groupBy に残す。比率の再計算、重み付き平均、複数表の自動 JOIN、任意の metrics 式は対象外。SQL の表名は単一の別名として引用する。

## 開発

Node.js 24 と npm を使う。通常のビルドとテストはこのリポジトリ内の定義だけで実行できる。

```sh
npm ci
npm test
npm pack
```

生成した tgz を利用先で npm install して試せる。Queria Viz は文書の relations に対応したバージョンを使う。

## ライセンス

[MIT](LICENSE)。同梱の `ontology.json` は [Queria Ontology](https://github.com/queria-io/ontology) の定義で、CC0 1.0 です。
