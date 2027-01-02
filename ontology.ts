import snapshot from "./snapshot.js";
type Check = { weights: number[]; modulus: number; digits_modulus: number };
type Format = {
  entity: string;
  pattern: string;
  columns: string[];
  review?: string;
  pad?: string;
  checked?: boolean;
};
type Scheme = {
  reviewTerms?: string[];
  aliases: string[];
  entities: string[];
  pattern: string;
  entityId: boolean;
  formats?: Record<string, Format>;
  check?: Check;
  requires?: string[];
  aliasesByValue?: string[][];
};
export type Definitions = {
  version: number;
  entities: Record<string, { aliases: string[]; pattern: string; kind: string; rdfTypes?: string[] }>;
  schemes: Record<string, Scheme>;
};
export type Identifier = {
  scheme: string;
  format: string;
  entity: string;
  pattern: RegExp;
  review?: string;
  requires?: string[];
  check?: Check;
  pad?: string;
  checked?: boolean;
  aliasesByValue?: string[][];
};
const key = (...s: string[]) => JSON.stringify(s);
const pattern = (s: string) => new RegExp("^(?:" + s + ")$", "u");
function put<T>(m: Map<string, T>, k: string, v: T) {
  if (!k || m.has(k)) throw Error("Duplicate ontology entry: " + k);
  m.set(k, v);
}
// Only trusted, version-pinned definitions: patterns are regular expressions, never executable SQL.
export function loadOntology(data: Definitions) {
  if (data.version !== 1) throw Error("Unsupported ontology version");
  const classes = new Map<string, string>(),
    names = new Map<string, string>(),
    schemes = new Map<string, string>(),
    bindings = new Map<string, Identifier>();
  const formats = new Map<string, Identifier[]>(),
    requirements = new Map<string, string[]>();
  for (const [name, e] of Object.entries(data.entities)) {
    for (const alias of [name, ...e.aliases]) put(names, alias, name);
    for (const uri of e.rdfTypes ?? []) {
      if (!/^[a-z][a-z0-9+.-]*:[^\s]+$/i.test(uri)) throw Error("Invalid RDF class URI: " + uri);
      put(classes, uri, name);
    }
  }
  for (const [name, s] of Object.entries(data.schemes)) {
    for (const alias of [name, ...s.aliases]) put(schemes, alias, name);
    for (const entity of [...s.entities, ...(s.requires ?? [])])
      if (names.get(entity) !== entity) throw Error("Unknown entity: " + entity);
    if (s.check) {
      const { weights, modulus, digits_modulus } = s.check;
      if (
        !weights.length ||
        ![...weights, modulus, digits_modulus].every(
          (n) => Number.isSafeInteger(n) && n > 0 && n < 1000,
        ) ||
        digits_modulus !== 10
      )
        throw Error("Invalid check rule");
    }
    const entries: Identifier[] = [];
    const rules =
      s.formats ??
      (s.entities.length === 1
        ? { standard: { entity: s.entities[0], pattern: s.pattern, columns: [] } }
        : {});
    for (const [format, r] of Object.entries<Format>(rules)) {
      if (!s.entities.includes(r.entity) || !format || !r.pattern)
        throw Error("Invalid format " + name);
      if (s.check && (!!r.checked === (r.pad !== undefined) || !/^0*$/.test(r.pad ?? "")))
        throw Error("Invalid conversion " + name);
      const id = {
        scheme: name,
        format,
        entity: r.entity,
        pattern: pattern(r.pattern),
        review: r.review,
        requires: s.requires,
        check: s.check,
        checked: r.checked,
        pad: r.pad,
        aliasesByValue: s.aliasesByValue,
      };
      if (s.requires) requirements.set(r.entity, s.requires);
      for (const col of r.columns) put(bindings, key(r.entity, col), id);
      entries.push(id);
    }
    for (const pair of s.aliasesByValue ?? []) {
      if (
        pair.length !== 2 ||
        new Set(pair).size !== 2 ||
        !s.entities.some((e) => pair.every((k) => bindings.get(key(e, k))?.scheme === name))
      )
        throw Error("Invalid alias pair");
    }
    formats.set(name, entries);
  }
  function identifier(scheme: string, format?: string) {
    const list = formats.get(schemes.get(scheme) ?? "") ?? [];
    return format ? list.find((x) => x.format === format) : list.length === 1 ? list[0] : undefined;
  }
  return {
    entityForClass: (uri: string) => classes.get(uri),
    entity: (e?: string) => (e ? (names.get(e) ?? e) : undefined),
    infer: (e: string, col: string) => bindings.get(key(names.get(e) ?? e, col)),
    required: (e: string) => requirements.get(e) ?? [],
    identifier,
    scheme: (name: string) => {
      const s = schemes.get(name);
      return s ? data.schemes[s] : undefined;
    },
    convert(value: string, scheme: string, from: string, to: string) {
      const src = identifier(scheme, from),
        dest = identifier(scheme, to);
      if (!src || !dest || src.entity !== dest.entity) throw Error("Incompatible representations");
      const normalized = canonicalValue(value, src);
      if (normalized === undefined) throw Error("Invalid source code");
      if (from === to) return value;
      if (!src.check) throw Error("A lookup table is required");
      const result = dest.checked ? normalized : normalized.slice(0, -1 - (dest.pad?.length ?? 0));
      if (canonicalValue(result, dest) !== normalized) throw Error("Lossy conversion");
      return result;
    },
  };
}
export type Ontology = ReturnType<typeof loadOntology>;
export const ontology = loadOntology(snapshot);
export function canonicalValue(value: unknown, id: Identifier) {
  if (typeof value !== "string" || !value || !id.pattern.test(value)) return;
  if (!id.check) return value;
  const { weights, modulus, digits_modulus } = id.check;
  const body = id.checked ? value.slice(0, -1) : value + (id.pad ?? "");
  if (!/^\d+$/.test(body) || body.length !== weights.length) return;
  const sum = weights.reduce((n, w, i) => n + w * Number(body[i]), 0);
  const checked = body + ((modulus - (sum % modulus)) % digits_modulus);
  if (!id.checked || value === checked) return checked;
}
