# Queria セマンティックモデル

`@queria-io/semantic` は FDL の列宣言とキーの値から、Queria Viz の文書に渡す `relations` と、判断を保留した理由を返す。ESM と TypeScript 型定義を同梱。実行時の依存はゼロ。試作版のため npm 公開は無効にしている。

## 最小例

```js
import { readTable, dimension, compileRelations } from '@queria-io/semantic'

const areas = readTable({
  name: 'areas',
  columns: [{ name: 'pref_code', entity: 'prefecture' }]
}, [{ pref_code: '13' }, { pref_code: '13' }, { pref_code: '27' }])

const feeds = readTable({
  name: 'feeds',
  schema: { fields: [{ name: 'prefecture_code', 'fdl:entity': 'jp.prefecture' }] }
}, [{ prefecture_code: '27' }])

const regions = dimension(areas, 'regions', ['pref_code'])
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

- `readTable(resource, rows, options)` は FDL v2 の schema.fields / schema.primaryKey と従来の columns / primary_key を受け取る。role、unit、granularity、aggregate を読み、旧称 city、prefecture などを正規化する。options.name には文書内の別名を渡せる。
- rows には、その版・抽出条件の対象全行を渡す。キー列だけに絞ってよい。サンプルを渡した場合はサンプル内だけの検査になる。ライブラリはネットワークアクセスせず、版の固定と行の取得は呼び出し側で行う。
- 識別子体系と表現形式を分ける。従来の entity と列名から都道府県、市区町村、法人等の一部を推定する。国・統計地域コードは体系を推定できても連動を保留する。form: name は名称として扱う。
- この試作用の入力では、列に identifier として jp.legal_entity_number、jp.school_code、jp.station_group_code、jp.medical_institution_code を直接指定できる。これは FDL の正式な拡張ではない。独自の識別子は options.identifiers に列名をキーとして {entity, scheme, format, pattern} を渡す。pattern は全体一致の正規表現にする。定義はアプリで信頼したものを使う。

## Vocabulary から読み込む

0.0.2 は信頼する版の ontology.json を直接渡せる。省略すると同梱した定義を使う。パターンは正規表現として使うので、出所と版を固定する。

```js
import { loadOntology, readTable } from '@queria-io/semantic'
import definitions from './ontology.json' with { type: 'json' }
const registry = loadOntology(definitions)
const scheme = 'jp.local_government_code'
const code = registry.convert('13101', scheme, 'city5', 'city6') // 131016
const table = readTable({
  name: 'cities',
  columns: [{ name: 'lg_code', entity: 'city' }]
}, [{ lg_code: code }], { ontology: registry })
```

5桁と6桁が両方ある場合は、定義された列の組で全行が一致したときだけ親と同じ形式の列を選ぶ。片側に5桁、もう片側に6桁しかないときは、先に convert でそろえた列を描画側の表にも用意する。SQL は自動変換しない。変換表が必要な国コードや異なる地理階層は変換を拒否する。

開発時は VOCABULARY_ROOT に Vocabulary のディレクトリを指定し、`npm run vocabulary` で同梱の ontology.json を更新する。`npm run check:vocabulary` で元の定義と照合する。更新後は差分を確認し、npm test を実行する。

## 判断を保留する場合

`findSharedEntities` は共通する対象の種類を、`findRelatedTables` は渡された表から候補を返す。対象が共通でも、そのまま結合できるとは限らない。

| reviews の reason | 確認内容 |
|---|---|
| missing-key | 親の主キー、複合キーの不足、名称のみの列 |
| ambiguous | 本人と承継先など、同じ対象への参照が複数 |
| unsupported | 識別子体系や表現が不明 |
| incompatible | 体系・形式・対象の不一致。5桁と6桁はあらかじめ正規化する |
| invalid-value | 欠損、桁数、型、都道府県の範囲、6桁自治体コードの検査数字等 |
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

生成した tgz を利用先で npm install して試せる。Queria Viz は文書の relations に対応した版を使う。
