#!/usr/bin/env node
// xppc - AX2012 X++ project "compiler".
// Splits an .xpo export into a folder tree (one .xpp file per method) and
// builds that folder back into a single importable .xpo file.
'use strict';

const fs = require('fs');
const path = require('path');

const CRLF = '\r\n';
const BOM = '﻿';
const XPO_HEADER = 'Exportfile for AOT version 1.0 or later' + CRLF + 'Formatversion: 1' + CRLF + CRLF;
const META_FILE = '_meta.xpo';
const PROJECT_FILE = 'xppproj.json';
const PRN_FILE = 'project.prn.xpo';
const MARK_METHODS = '%%XPP-METHODS';
const MARK_SOURCE = '%%XPP-SOURCE';

// Element type code (***Element: XXX) -> folder name. All UT? codes (EDTs) go to ExtendedDataTypes.
// Unknown codes use the code itself.
const TYPE_FOLDERS = {
  DBE: 'BaseEnums', DBT: 'Tables', VIE: 'Views', MAP: 'Maps',
  MCR: 'Macros', CLS: 'Classes', QUE: 'Queries', FRM: 'Forms', JOB: 'Jobs', FTM: 'MenuItems', MNU: 'Menus',
  SRP: 'SSRSReports', SPV: 'SecurityPrivileges', SDT: 'SecurityDuties', SRO: 'SecurityRoles',
};
const typeFolder = (code) => TYPE_FOLDERS[code] || (/^UT[A-Z]$/.test(code) ? 'ExtendedDataTypes' : code);
// Build order for elements not in xppproj.json: enums and EDTs, tables, code, UI, then security
// (privileges point at menu items, duties at privileges, roles at duties). Others go after.
const TYPE_ORDER = ['DBE', 'UT', 'DBT', 'MAP', 'VIE', 'MCR', 'CLS', 'QUE', 'SRP', 'FRM', 'FTM', 'MNU', 'SPV', 'SDT', 'SRO', 'JOB'];
// Project node ids by node key (element code; menu items are FTM1 display, FTM2 output, FTM3 action).
// All taken from a real AX2012 export. Override or extend in xppproj.json "nodeTypes".
const DEFAULT_NODE_TYPES = {
  DBE: { utilType: 40, nodeType: 209 },
  UTS: { utilType: 41, nodeType: 234 }, UTR: { utilType: 41, nodeType: 233 },
  UTE: { utilType: 41, nodeType: 228 }, UTZ: { utilType: 41, nodeType: 256 },
  DBT: { utilType: 44, nodeType: 204 }, MAP: { utilType: 44, nodeType: 236 }, VIE: { utilType: 44, nodeType: 243 },
  MCR: { utilType: 4, nodeType: 218 },
  CLS: { utilType: 45, nodeType: 329 },
  FRM: { utilType: 11, nodeType: 201 },
  SRP: { utilType: 85, nodeType: 1439 },
  FTM1: { utilType: 1, nodeType: 296 }, FTM2: { utilType: 2, nodeType: 296 }, FTM3: { utilType: 3, nodeType: 296 },
  MNU: { utilType: 16, nodeType: 205 },
  SPV: { utilType: 134, nodeType: 1628 }, SDT: { utilType: 135, nodeType: 1630 }, SRO: { utilType: 133, nodeType: 1626 },
  JOB: { utilType: 5, nodeType: 215 },
};
// Block keyword -> folder used for methods nested inside a named block.
const BLOCK_FOLDERS = { DATASOURCE: 'DataSources', CONTROL: 'Controls', FIELD: 'Fields', DATAFIELD: 'Fields' };
// Named blocks left out of method folder paths (a form datasource's OBJECTPOOL repeats its name).
const PATH_SKIP = new Set(['OBJECTPOOL']);

// ---------------------------------------------------------------- helpers

const readText = (f) => fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
const splitLines = (s) => s.replace(/\r\n?/g, '\n').split('\n');
const writeText = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s, 'utf8'); };
const indentOf = (l) => l.match(/^ */)[0].length;
const firstToken = (l) => { const m = l.match(/^\s*([A-Z][A-Z_0-9]*)\b/); return m ? m[1] : null; };
const safeName = (n) => n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '_') || '_';
const toPosix = (p) => p.split(path.sep).join('/');
const typeRank = (code) => {
  const i = TYPE_ORDER.indexOf(/^UT[A-Z]$/.test(code) ? 'UT' : code);
  return i < 0 ? TYPE_ORDER.length : i;
};
// Key into node types: the element code, except menu items, which split by their 'Type: N' line.
function nodeKey(code, lines) {
  if (code !== 'FTM') return code;
  const t = lines.map((l) => l.match(/^\s*Type:\s*(\d+)\s*$/)).find(Boolean);
  return t ? 'FTM' + t[1] : 'FTM';
}

function die(msg) { console.error('error: ' + msg); process.exit(1); }
function warn(msg) { console.warn('warning: ' + msg); }

// Methods files contain code lines without the XPO '#' prefix.
function readMethodFile(f) {
  let s = readText(f).replace(/\r\n?/g, '\n');
  if (s.endsWith('\n')) s = s.slice(0, -1);
  return s.split('\n');
}
function writeMethodFile(f, codeLines) { writeText(f, codeLines.join(CRLF) + CRLF); }

// ---------------------------------------------------------------- XPO parsing

// Split file content into elements: [{ code, lines: [...] }] (lines include the ***Element line).
function splitElements(text) {
  const lines = splitLines(text.replace(/^﻿/, ''));
  const elements = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^\*\*\*Element: (\w+)\s*$/);
    if (m) {
      cur = { code: m[1], lines: [line] };
      elements.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return elements;
}

function elementName(el) {
  for (const l of el.lines.slice(1)) {
    const m = l.match(/^\s*[A-Z]+ #(.+?)\s*$/);
    if (m) return m[1];
  }
  return null;
}

// Parse one SOURCE block starting at index i. Returns { name, code, end } where end is ENDSOURCE index.
function parseSource(lines, i, ctx) {
  const name = lines[i].match(/SOURCE #(.*)$/)[1].trimEnd();
  const prefix = ' '.repeat(indentOf(lines[i]) + 2) + '#';
  const code = [];
  let j = i + 1;
  for (; j < lines.length; j++) {
    const l = lines[j];
    if (l.trim() === 'ENDSOURCE' && indentOf(l) === indentOf(lines[i])) break;
    if (!l.startsWith(prefix)) die(`${ctx}: unexpected line ${j + 1} inside SOURCE #${name}: ${JSON.stringify(l)}`);
    code.push(l.slice(prefix.length));
  }
  if (j >= lines.length) die(`${ctx}: SOURCE #${name} has no ENDSOURCE`);
  return { name, code, end: j };
}

// Turn an element into a skeleton (_meta.xpo) plus method files.
// Returns { meta: string[], files: [{ rel, code }] }.
function unpackElement(el, ctx) {
  const lines = el.lines;
  const endKeywords = new Set();
  for (const l of lines) { const t = firstToken(l); if (t && t.startsWith('END')) endKeywords.add(t.slice(3)); }

  const meta = [];
  const files = [];
  const usedFolders = new Set();
  const stack = []; // { kw, name }

  const folderFor = () => {
    const segs = [];
    const named = stack.slice(1).filter((b) => b.name && !PATH_SKIP.has(b.kw));
    // Controls are nested deeply but names are unique per form: keep only the innermost.
    let lastControl = -1;
    named.forEach((b, idx) => { if (b.kw === 'CONTROL') lastControl = idx; });
    named.forEach((b, idx) => {
      if (b.kw === 'CONTROL' && idx !== lastControl) return;
      segs.push(BLOCK_FOLDERS[b.kw] || b.kw, safeName(b.name));
    });
    let folder = segs.join('/');
    let candidate = folder, n = 2;
    while (usedFolders.has(candidate.toLowerCase())) candidate = `${folder}~${n++}`;
    usedFolders.add(candidate.toLowerCase());
    return candidate;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tok = firstToken(line);

    // Name property inside PROPERTIES names the enclosing block (and OBJECTPOOL names its DATASOURCE).
    const nm = line.match(/^\s*Name\s+#(.+?)\s*$/);
    if (nm && stack.length >= 2 && stack[stack.length - 1].kw === 'PROPERTIES') {
      const owner = stack[stack.length - 2];
      if (!owner.name) owner.name = nm[1];
      if (owner.kw === 'OBJECTPOOL' && stack.length >= 3 && !stack[stack.length - 3].name) stack[stack.length - 3].name = nm[1];
    }

    if (tok === 'METHODS') {
      // Collect SOURCE blocks; if the block holds nothing else, replace it with a folder marker.
      const ind = indentOf(line);
      const methods = [];
      let j = i + 1, pure = true;
      for (; j < lines.length; j++) {
        const l = lines[j];
        if (l.trim() === 'ENDMETHODS' && indentOf(l) === ind) break;
        if (firstToken(l) === 'SOURCE' && /SOURCE #/.test(l)) { const s = parseSource(lines, j, ctx); methods.push(s); j = s.end; }
        else { pure = false; break; }
      }
      if (pure && j < lines.length) {
        const folder = folderFor();
        const seen = new Set();
        for (const m of methods) {
          const key = m.name.toLowerCase();
          if (seen.has(key) || safeName(m.name) !== m.name) { pure = false; break; }
          seen.add(key);
        }
        if (pure) {
          meta.push(line);
          meta.push(' '.repeat(ind + 2) + `${MARK_METHODS} ${folder} | ${methods.map((m) => m.name).join(' ')}`.trimEnd());
          meta.push(lines[j]);
          for (const m of methods) files.push({ rel: (folder ? folder + '/' : '') + m.name + '.xpp', code: m.code });
          i = j;
          continue;
        }
        usedFolders.delete(folder.toLowerCase());
      }
      // fall through: treat as a normal block, SOURCE handled individually below
    }

    if (tok === 'SOURCE' && /SOURCE #/.test(line)) {
      const s = parseSource(lines, i, ctx);
      const folder = folderFor();
      usedFolders.delete(folder.toLowerCase());
      let rel = (folder ? folder + '/' : '') + safeName(s.name || '_') + '.xpp';
      let n = 2;
      while (files.some((f) => f.rel.toLowerCase() === rel.toLowerCase())) rel = rel.replace(/(~\d+)?\.xpp$/, `~${n++}.xpp`);
      meta.push(line, ' '.repeat(indentOf(line) + 2) + `${MARK_SOURCE} ${rel}`, lines[s.end]);
      files.push({ rel, code: s.code });
      i = s.end;
      continue;
    }

    meta.push(line);
    // An END pops back to its matching block: some blocks never close (a DATASOURCE inside LINKTYPES).
    const open = tok && tok.startsWith('END') ? stack.map((b) => b.kw).lastIndexOf(tok.slice(3)) : -1;
    if (open >= 0) stack.length = open;
    else if (tok && endKeywords.has(tok)) {
      // Form datasource fields carry their name on the keyword line: 'DATAFIELD ItemId'.
      const bare = tok === 'DATAFIELD' ? line.match(/^\s*DATAFIELD\s+(\S.*?)\s*$/) : null;
      stack.push({ kw: tok, name: bare ? bare[1] : null });
    }
  }
  return { meta, files };
}

// ---------------------------------------------------------------- commands

function cmdUnpack(xpoFile, outDir) {
  if (!xpoFile) die('usage: xppc unpack <file.xpo> [outDir]');
  const text = readText(xpoFile);
  const elements = splitElements(text);
  if (!elements.length) die(`${xpoFile}: no ***Element sections found`);
  outDir = outDir || path.basename(xpoFile, path.extname(xpoFile));
  const srcDir = path.join(outDir, 'src');
  if (fs.existsSync(srcDir) && fs.readdirSync(srcDir).length) die(`${srcDir} is not empty; unpack into a new folder`);

  const proj = { name: null, output: null, elements: [], nodeTypes: {} };
  const byName = {};
  let prn = null;

  for (const el of elements) {
    if (el.code === 'END') continue;
    if (el.code === 'PRN') { prn = el; continue; }
    const name = elementName(el);
    if (!name) die(`could not find element name in ***Element: ${el.code}`);
    const rel = `${typeFolder(el.code)}/${safeName(name)}`;
    const { meta, files } = unpackElement(el, rel);
    writeText(path.join(srcDir, rel, META_FILE), meta.join(CRLF));
    for (const f of files) writeMethodFile(path.join(srcDir, rel, f.rel), f.code);
    proj.elements.push(rel);
    (byName[name.toLowerCase()] = byName[name.toLowerCase()] || []).push(nodeKey(el.code, el.lines));
    console.log(`  ${rel}  (${files.length} methods)`);
  }

  if (prn) {
    const pname = prn.lines.map((l) => l.match(/^\s*PROJECT #(.+?)\s*$/)).find(Boolean);
    proj.name = pname ? pname[1] : null;
    writeText(path.join(outDir, PRN_FILE), prn.lines.join(CRLF));
    // Learn node types the defaults don't cover. Names can repeat across types (a role and a
    // privilege both called X), so only learn when exactly one unknown type has that name.
    for (const node of parseNodes(prn.lines)) {
      if (node.utilType == null || keyForNode(node, {})) continue;
      const unknown = (byName[(node.name || '').toLowerCase()] || []).filter((k) => !DEFAULT_NODE_TYPES[k] && !proj.nodeTypes[k]);
      if (unknown.length === 1) proj.nodeTypes[unknown[0]] = { utilType: node.utilType, nodeType: node.nodeType };
    }
  }
  proj.name = proj.name || path.basename(outDir);
  proj.output = `build/${proj.name}.xpo`;
  writeText(path.join(outDir, PROJECT_FILE), JSON.stringify(proj, null, 2) + '\n');
  console.log(`unpacked ${proj.elements.length} elements into ${outDir}`);
}

function parseNodes(prnLines) {
  const nodes = [];
  for (let i = 0; i < prnLines.length; i++) {
    if (prnLines[i].trim() !== 'BEGINNODE') continue;
    const n = { start: i, indent: indentOf(prnLines[i]) };
    let j = i + 1;
    for (; j < prnLines.length && prnLines[j].trim() !== 'ENDNODE'; j++) {
      const m = prnLines[j].trim().match(/^(UTILTYPE|NODETYPE|NAME)\s+#?(.*)$/);
      if (m && m[1] === 'UTILTYPE') n.utilType = +m[2];
      if (m && m[1] === 'NODETYPE') n.nodeType = +m[2];
      if (m && m[1] === 'NAME') n.name = m[2];
    }
    n.end = j;
    nodes.push(n);
    i = j;
  }
  return nodes;
}

// Node key (DBT, FTM1, ...) whose ids match a project node, or null.
function keyForNode(node, projTypes) {
  const all = { ...DEFAULT_NODE_TYPES, ...projTypes };
  return Object.keys(all).find((k) => all[k].utilType === node.utilType && all[k].nodeType === node.nodeType) || null;
}
const keyFolder = (key) => typeFolder(key.replace(/^FTM\d$/, 'FTM'));

function loadProject(dir) {
  const f = path.join(dir, PROJECT_FILE);
  if (!fs.existsSync(f)) die(`${f} not found (run 'xppc unpack' or 'xppc init' first)`);
  const proj = JSON.parse(readText(f));
  proj.elements = proj.elements || [];
  proj.nodeTypes = proj.nodeTypes || {};
  return proj;
}

// Find every element folder (contains _meta.xpo) under src.
function discoverElements(srcDir) {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (fs.existsSync(path.join(p, META_FILE))) found.push(toPosix(path.relative(srcDir, p)));
        else walk(p);
      }
    }
  };
  if (fs.existsSync(srcDir)) walk(srcDir);
  return found;
}

function buildElement(elDir, rel) {
  const meta = splitLines(readText(path.join(elDir, META_FILE)));
  const out = [];
  const usedFiles = new Set();
  const srcBlock = (ind, name, codeLines) => {
    out.push(' '.repeat(ind) + 'SOURCE #' + name);
    for (const c of codeLines) out.push(' '.repeat(ind + 2) + '#' + c);
    out.push(' '.repeat(ind) + 'ENDSOURCE');
  };
  for (const line of meta) {
    const t = line.trim();
    if (t.startsWith(MARK_METHODS)) {
      const m = t.slice(MARK_METHODS.length).match(/^\s*(.*?)\s*\|\s*(.*)$/);
      if (!m) die(`${rel}: bad marker: ${t}`);
      const folder = m[1];
      const listed = m[2].split(/\s+/).filter(Boolean);
      const dir = path.join(elDir, folder);
      const onDisk = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.xpp') && fs.statSync(path.join(dir, f)).isFile()).map((f) => f.slice(0, -4))
        : [];
      const lower = new Map(onDisk.map((n) => [n.toLowerCase(), n]));
      const names = listed.filter((n) => lower.has(n.toLowerCase())).map((n) => lower.get(n.toLowerCase()));
      for (const n of listed) if (!lower.has(n.toLowerCase())) warn(`${rel}: method ${folder ? folder + '/' : ''}${n}.xpp deleted (import does not delete it from the AOT)`);
      const listedSet = new Set(listed.map((n) => n.toLowerCase()));
      const added = onDisk.filter((n) => !listedSet.has(n.toLowerCase())).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      const ind = line.indexOf('%');
      for (const n of [...names, ...added]) {
        const f = path.join(dir, n + '.xpp');
        usedFiles.add(path.resolve(f).toLowerCase());
        srcBlock(ind, n, readMethodFile(f));
      }
      continue;
    }
    if (t.startsWith(MARK_SOURCE)) {
      const relFile = t.slice(MARK_SOURCE.length).trim();
      const f = path.join(elDir, relFile);
      if (!fs.existsSync(f)) die(`${rel}: missing ${relFile}`);
      usedFiles.add(path.resolve(f).toLowerCase());
      const ind = line.indexOf('%');
      // The SOURCE line itself is kept in meta; just emit the code.
      for (const c of readMethodFile(f)) out.push(' '.repeat(ind) + '#' + c);
      continue;
    }
    out.push(line);
  }
  // Report .xpp files that no marker picked up (e.g. a new folder without a METHODS block).
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.xpp') && !usedFiles.has(path.resolve(p).toLowerCase()))
        warn(`${rel}: ${toPosix(path.relative(elDir, p))} is not part of any METHODS block and was ignored`);
    }
  };
  walk(elDir);
  return out;
}

function buildProjectElement(proj, dir, included) {
  // included: [{ rel, code, key, name }]
  const prnPath = path.join(dir, PRN_FILE);
  const nodeTypeFor = (key) => proj.nodeTypes[key] || DEFAULT_NODE_TYPES[key];

  let lines;
  if (fs.existsSync(prnPath)) {
    lines = splitLines(readText(prnPath));
  } else {
    lines = ['***Element: PRN', '', `; Microsoft Dynamics AX Project : ${proj.name} unloaded`,
      '; --------------------------------------------------------------------------------', '  PROJECTVERSION 2', '  ',
      `  PROJECT #${proj.name}`, '  SHARED', '  PROPERTIES', `    Name                #${proj.name}`, '  ENDPROPERTIES', '  ',
      '    PROJECTCLASS ProjectNode', '  ENDPROJECT', '  ', '', ''];
  }

  // Match nodes to elements by type folder + name (names repeat across types). A node whose ids
  // aren't known matches by name alone.
  const id = (folder, name) => `${folder.toLowerCase()}:${name.toLowerCase()}`;
  const includedIds = new Set(included.map((e) => id(typeFolder(e.code), e.name)));
  const includedNames = new Set(included.map((e) => e.name.toLowerCase()));
  // Elements listed in xppproj.json are "ours": deleting their folder removes their project node.
  // (typeFolder also maps old raw-code folders such as DBE/ to their current name.)
  const knownBefore = new Set(proj.elements.map((r) => id(typeFolder(path.dirname(r).split('/').pop()), path.basename(r))));
  const nodeId = (n) => { const k = keyForNode(n, proj.nodeTypes); return k ? id(keyFolder(k), n.name || '') : null; };

  const nodes = parseNodes(lines);
  const remove = new Set();
  const present = new Set();
  for (const n of nodes) {
    const nid = nodeId(n);
    const nm = (n.name || '').toLowerCase();
    present.add(nid || nm);
    const gone = nid ? knownBefore.has(nid) && !includedIds.has(nid)
      : [...knownBefore].some((k) => k.endsWith(':' + nm)) && !includedNames.has(nm);
    if (gone) for (let k = n.start; k <= n.end; k++) remove.add(k);
  }
  lines = lines.filter((_, k) => !remove.has(k));

  for (const el of included) {
    const eid = id(typeFolder(el.code), el.name);
    if (present.has(eid) || present.has(el.name.toLowerCase())) continue;
    const nt = nodeTypeFor(el.key);
    if (!nt) {
      warn(`no project node type known for ${el.key} (${el.name}); add "nodeTypes": {"${el.key}": {"utilType": N, "nodeType": N}} to ${PROJECT_FILE}. It is still imported, just not listed in the project.`);
      continue;
    }
    // Put it after the last node of the same type, so it lands in that type's project group.
    const sibling = parseNodes(lines).filter((n) => n.utilType === nt.utilType && n.nodeType === nt.nodeType).pop();
    let at, ind;
    if (sibling) { at = sibling.end + 1; ind = sibling.indent; }
    else {
      at = lines.findIndex((l) => l.trim() === 'ENDPROJECT');
      if (at < 0) die(`${PRN_FILE}: no ENDPROJECT line`);
      ind = 4;
    }
    const p = ' '.repeat(ind), q = ' '.repeat(ind + 2);
    lines.splice(at, 0, p + 'BEGINNODE', q + 'FILETYPE 0', q + `UTILTYPE ${nt.utilType}`, q + 'UTILOBJECTID 0',
      q + `NODETYPE ${nt.nodeType}`, q + `NAME #${el.name}`, p + 'ENDNODE');
    present.add(eid);
  }
  return lines;
}

function cmdBuild(dir, outFile) {
  dir = dir || '.';
  const proj = loadProject(dir);
  const srcDir = path.join(dir, 'src');
  const onDisk = discoverElements(srcDir);
  const onDiskSet = new Set(onDisk.map((r) => r.toLowerCase()));
  const ordered = proj.elements.filter((r) => onDiskSet.has(r.toLowerCase()));
  const orderedSet = new Set(ordered.map((r) => r.toLowerCase()));
  for (const r of proj.elements) if (!onDiskSet.has(r.toLowerCase())) warn(`element ${r} was removed (import does not delete it from the AOT)`);

  const included = [];
  const parts = [];
  const build = (rel) => {
    const lines = buildElement(path.join(srcDir, rel), rel);
    const m = lines[0].match(/^\*\*\*Element: (\w+)/);
    if (!m) die(`${rel}/${META_FILE}: first line must be '***Element: <TYPE>'`);
    const name = elementName({ lines }) || path.basename(rel);
    included.push({ rel, code: m[1], key: nodeKey(m[1], lines), name });
    return { rel, code: m[1], lines };
  };
  for (const rel of ordered) parts.push(build(rel));
  const fresh = onDisk.filter((r) => !orderedSet.has(r.toLowerCase())).map(build)
    .sort((a, b) => typeRank(a.code) - typeRank(b.code) || a.rel.localeCompare(b.rel));
  parts.push(...fresh);

  let out = BOM + XPO_HEADER;
  for (const p of parts) out += p.lines.join(CRLF) + CRLF;
  out += buildProjectElement(proj, dir, included).join(CRLF) + CRLF;
  out += '***Element: END' + CRLF;

  outFile = outFile || path.join(dir, proj.output || `build/${proj.name}.xpo`);
  writeText(outFile, out);
  const methods = parts.reduce((n, p) => n + p.lines.filter((l) => /^\s*SOURCE #/.test(l)).length, 0);
  console.log(`built ${outFile}: ${parts.length} elements, ${methods} methods`);
}

function cmdInit(name, dir) {
  if (!name) die('usage: xppc init <ProjectName> [dir]');
  dir = dir || name;
  if (fs.existsSync(path.join(dir, PROJECT_FILE))) die(`${dir} already has a ${PROJECT_FILE}`);
  const proj = { name, output: `build/${name}.xpo`, elements: [], nodeTypes: {} };
  writeText(path.join(dir, PROJECT_FILE), JSON.stringify(proj, null, 2) + '\n');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  console.log(`created ${dir}/${PROJECT_FILE}`);
}

const TEMPLATES = {
  class: (n) => ({
    folder: 'Classes', code: 'CLS',
    meta: ['***Element: CLS', '', `; Microsoft Dynamics AX Class: ${n} unloaded`,
      '; --------------------------------------------------------------------------------', '  CLSVERSION 1', '  ',
      `  CLASS #${n}`, '    PROPERTIES', `      Name                #${n}`, '      Extends             #',
      '      RunOn               #Called from', '    ENDPROPERTIES', '    ', '    METHODS',
      `      ${MARK_METHODS}  | classDeclaration`, '    ENDMETHODS', '  ENDCLASS', '', ''],
    files: { 'classDeclaration.xpp': [`class ${n}`, '{', '}'],
      'run.xpp': ['public void run()', '{', '}'] },
  }),
  job: (n) => ({
    folder: 'Jobs', code: 'JOB',
    meta: ['***Element: JOB', '', `; Microsoft Dynamics AX Job: ${n} unloaded`,
      '; --------------------------------------------------------------------------------', '  JOBVERSION 1', '  ',
      `  SOURCE #${n}`, `    ${MARK_SOURCE} ${n}.xpp`, '  ENDSOURCE', '  PROPERTIES',
      '  ENDPROPERTIES', '  ', '', ''],
    files: { [`${n}.xpp`]: [`static void ${n}(Args _args)`, '{', '}'] },
  }),
};

function cmdNew(kind, name, dir) {
  if (!TEMPLATES[kind] || !name) die(`usage: xppc new <${Object.keys(TEMPLATES).join('|')}> <Name> [projectDir]`);
  dir = dir || '.';
  loadProject(dir);
  const t = TEMPLATES[kind](name);
  const elDir = path.join(dir, 'src', t.folder, safeName(name));
  if (fs.existsSync(elDir)) die(`${elDir} already exists`);
  writeText(path.join(elDir, META_FILE), t.meta.join(CRLF));
  for (const [f, code] of Object.entries(t.files)) writeMethodFile(path.join(elDir, f), code);
  console.log(`created ${elDir}`);
}

function usage() {
  console.log(`xppc - AX2012 X++ folder <-> .xpo

  xppc unpack <file.xpo> [outDir]     split an exported .xpo into a project folder
  xppc build  [projectDir] [-o file]  build the project folder into one .xpo
  xppc init   <ProjectName> [dir]     start an empty project folder
  xppc new    <class|job> <Name> [projectDir]
                                      scaffold a new element
  xppc roundtrip <file.xpo>           unpack+build into a temp dir and compare`);
}

function cmdRoundtrip(xpoFile) {
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xppc-'));
  const proj = path.join(tmp, 'p');
  cmdUnpack(xpoFile, proj);
  const out = path.join(tmp, 'out.xpo');
  cmdBuild(proj, out);
  const a = fs.readFileSync(xpoFile), b = fs.readFileSync(out);
  if (a.equals(b)) { console.log('roundtrip OK: output is byte-identical'); return; }
  const la = splitLines(readText(xpoFile)), lb = splitLines(readText(out));
  const k = la.findIndex((l, i) => l !== lb[i]);
  console.log(`roundtrip DIFFERS (sizes ${a.length} vs ${b.length}); first difference at line ${k + 1}:`);
  console.log('  original: ' + JSON.stringify(la[k]));
  console.log('  rebuilt : ' + JSON.stringify(lb[k]));
  console.log(`temp files kept in ${tmp}`);
  process.exitCode = 1;
}

const [cmd, ...args] = process.argv.slice(2);
const oIdx = args.indexOf('-o');
const outOpt = oIdx >= 0 ? args.splice(oIdx, 2)[1] : undefined;
switch (cmd) {
  case 'unpack': cmdUnpack(args[0], args[1]); break;
  case 'build': cmdBuild(args[0], outOpt); break;
  case 'init': cmdInit(args[0], args[1]); break;
  case 'new': cmdNew(args[0], args[1], args[2]); break;
  case 'roundtrip': cmdRoundtrip(args[0]); break;
  default: usage(); if (cmd && cmd !== 'help' && cmd !== '-h' && cmd !== '--help') process.exitCode = 1;
}
