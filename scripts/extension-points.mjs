import ts from "typescript";

const kinds = new Set(["view", "action", "policy", "service", "provider"]);

function parse(source) {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (file.parseDiagnostics.length) throw new Error("Cannot inspect invalid TypeScript");
  return file;
}

function namedCall(node, name) {
  return node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
}

function key(property) {
  if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return null;
  return property.name.text;
}

function declared(source) {
  const definitions = parse(source).statements.filter(ts.isVariableStatement)
    .flatMap(item => item.declarationList.declarations.map(declaration => declaration.initializer))
    .filter(node => namedCall(node, "createExtensionKit"));
  const points = definitions[0]?.arguments[0];
  if (definitions.length !== 1 || !points || !ts.isObjectLiteralExpression(points)) throw new Error("Expected one literal extension kit");
  const seen = new Set();
  return points.properties.map(property => {
    const id = key(property);
    if (!id || !/^[a-z][\w-]*(?:\.[a-z][\w-]*)*$/.test(id) || seen.has(id)
      || !ts.isStringLiteral(property.initializer) || !kinds.has(property.initializer.text)) {
      throw new Error("Expected unique literal extension points");
    }
    seen.add(id);
    return { id, kind: property.initializer.text, version: 1 };
  });
}

function contributions(source) {
  const entry = parse(source).statements.find(node => ts.isExportAssignment(node) && !node.isExportEquals);
  const definition = namedCall(entry?.expression, "defineExtension") ? entry.expression.arguments[0] : undefined;
  if (!definition || !ts.isObjectLiteralExpression(definition) || definition.properties.some(item => !key(item))) return null;
  const list = definition.properties.find(property => key(property) === "contributes")?.initializer;
  if (!list || !ts.isObjectLiteralExpression(list)) return null;
  const names = list.properties.map(key);
  return names.every(Boolean) ? names : null;
}

export function discover({ host, kind, query = "" }, folders, io, catalog) {
  if ((host !== undefined && !Object.hasOwn(folders, host)) || (kind !== undefined && !kinds.has(kind))
    || typeof query !== "string" || query.length > 128) throw new Error("Invalid point filter");
  const unresolved = [];
  const points = [];
  const search = query.trim().toLowerCase();
  for (const [name, folder] of Object.entries(folders)) {
    if (host && name !== host) continue;
    const file = `${folder}/kit.ts`;
    const source = io.read(file);
    if (!source) throw new Error(`Missing ${name} kit`);
    const entries = declared(source).map(point => ({
      ...point, host: name, file, examples: [], installed: [],
      type: `NonNullable<Parameters<typeof defineExtension>[0]["contributes"]["${point.id}"]>[number]`,
    }));
    const byId = new Map(entries.map(point => [point.id, point]));
    function index(text, entry, bucket) {
      let ids;
      try { ids = contributions(text); } catch { ids = null; }
      if (!ids || ids.some(id => !byId.has(id))) unresolved.push({ host: name, ...entry, origin: bucket });
      for (const id of new Set(ids)) byId.get(id)?.[bucket].push(entry);
    }
    for (const { id, hosts, revision } of catalog.available) {
      if (hosts.includes(name)) index(io.read(`extensions/recipes/${id}/${revision}/${name}.ts.txt`), { id, revision }, "examples");
    }
    for (const { id, hosts, enabled, modified } of catalog.installed) {
      if (hosts.includes(name)) index(io.read(`${folder}/mod-${id}.ts`), { id, enabled, modified }, "installed");
    }
    for (const point of entries) {
      if (kind && point.kind !== kind) continue;
      if (search && ![point.id, ...point.examples.map(row => row.id), ...point.installed.map(row => row.id)]
        .some(id => id.toLowerCase().includes(search))) continue;
      points.push(point);
    }
  }
  return { points, unresolved };
}
