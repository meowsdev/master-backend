#!/usr/bin/env node
/**
 * schema.prisma  ->  prisma/database-er-diagram.drawio
 *
 * ডায়াগ্রামটা হাতে আঁকা নয়, স্কিমা থেকে বানানো। তাই স্কিমা বদলালেই আবার চালাতে হয়:
 *
 *   npm run erd          ডায়াগ্রাম নতুন করে বানায়
 *   npm run erd:check    বানানো ফাইলটা স্কিমার সাথে মিলছে কিনা দেখে (CI / কমিটের আগে)
 *
 * কোনো npm প্যাকেজ লাগে না — শুধু Node।
 *
 * রঙের নিয়ম: যে টেবিলের দিকে অন্যরা FK দিয়ে ইশারা করে, তার হেডারে নিজের একটা রঙ।
 * সেই আইডি যেখানেই FK হিসেবে আছে, সেই ঘরটাও ঠিক একই রঙে ভরা। তীর নেই।
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ERD_DIR = __dirname;
const PRISMA_DIR = path.join(ERD_DIR, '..');
const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

// --schema= / --out= শুধু পরীক্ষার জন্য; সাধারণ ব্যবহারে লাগে না।
const SCHEMA = arg('schema', path.join(PRISMA_DIR, 'schema.prisma'));
const NOTES = path.join(ERD_DIR, 'table-notes.json');
const OUT = arg('out', path.join(PRISMA_DIR, 'database-er-diagram.drawio'));

const CHECK = process.argv.includes('--check');

// ---------------------------------------------------------------- parse ----

function parseSchema(src) {
  const enums = new Set();
  for (const m of src.matchAll(/^enum (\w+) \{/gm)) enums.add(m[1]);

  const bodies = new Map();
  for (const m of src.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) bodies.set(m[1], m[2]);

  const sqlType = (ptype, attrs, isId) => {
    const arr = ptype.endsWith('[]');
    const base = ptype.replace(/[?[\]]+$/, '');
    let t;
    const varchar = attrs.match(/@db\.VarChar\((\d+)\)/);
    const dec = attrs.match(/@db\.Decimal\((\d+),\s*(\d+)\)/);
    if (varchar) t = `VARCHAR(${varchar[1]})`;
    else if (attrs.includes('@db.Text')) t = 'TEXT';
    else if (dec) t = `DECIMAL(${dec[1]},${dec[2]})`;
    else if (attrs.includes('@db.Date')) t = 'DATE';
    else if (enums.has(base)) t = 'ENUM';
    else if (base === 'String') t = isId && attrs.includes('uuid()') ? 'UUID' : 'TEXT';
    else if (base === 'Int') t = 'INT';
    else if (base === 'BigInt') t = attrs.includes('autoincrement()') ? 'BIGSERIAL' : 'BIGINT';
    else if (base === 'DateTime') t = 'TIMESTAMP';
    else if (base === 'Boolean') t = 'BOOLEAN';
    else if (base === 'Json') t = 'JSONB';
    else if (base === 'Decimal') t = 'DECIMAL';
    else if (base === 'Float') t = 'DOUBLE';
    else t = base.toUpperCase();
    return arr ? `${t}[]` : t;
  };

  const tables = new Map();
  const fks = []; // { model, column, target }

  for (const [name, body] of bodies) {
    const cols = [];
    let pkType = 'UUID';
    for (const raw of body.split('\n')) {
      const s = raw.trim();
      if (!s || s.startsWith('//') || s.startsWith('@@')) continue;
      const m = s.match(/^(\w+)\s+(\S+)(.*)$/);
      if (!m) continue;
      const [, fname, ftype, attrs] = m;
      const base = ftype.replace(/[?[\]]+$/, '');
      if (bodies.has(base)) {
        // a relation field, not a real column
        const rel = attrs.match(/@relation\((?:"[^"]*",\s*)?fields:\s*\[([^\]]+)\],\s*references:/);
        if (rel) for (const f of rel[1].split(',')) fks.push({ model: name, column: f.trim(), target: base });
        continue;
      }
      const isId = attrs.includes('@id');
      const type = sqlType(ftype, attrs, isId);
      if (isId) pkType = type;
      cols.push({ name: fname, type, pk: isId, uniq: attrs.includes('@unique'), fk: null });
    }
    tables.set(name, { cols, pkType });
  }

  // point the FK columns at their parent and borrow the parent's id type
  const parents = new Map();
  for (const { model, column, target } of fks) {
    const col = tables.get(model).cols.find((c) => c.name === column);
    if (!col) continue;
    col.fk = target;
    col.type = tables.get(target).pkType;
    if (!parents.has(target)) parents.set(target, 0);
    parents.set(target, parents.get(target) + 1);
  }
  return { tables, parents, fkCount: fks.length };
}

// --------------------------------------------------------------- colours ---

const PALETTE = [
  '#FFCDD2', '#C8E6C9', '#BBDEFB', '#FFE0B2', '#E1BEE7', '#B2DFDB',
  '#F0F4C3', '#D1C4E9', '#FFCCBC', '#B3E5FC', '#DCEDC8', '#F8BBD0',
  '#CFD8DC', '#FFF9C4', '#C5CAE9', '#B2EBF2', '#FFECB3', '#D7CCC8',
  '#E6EE9C', '#80DEEA', '#FFAB91', '#A5D6A7', '#90CAF9', '#CE93D8',
];
const NEUTRAL = '#EEEEEE';

// ---------------------------------------------------------------- build ----

const CW_KEY = 34;
const CW_NAME = 158;
const CW_TYPE = 118;
const TW = CW_KEY + CW_NAME + CW_TYPE;
const ROW = 18;
const HDR = 26;
const GX = 46;
const GY = 46;
const NCOL = 7;
const HEAD_H = 52;
const GROUP_GAP = 70;

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function build(parsed, notes) {
  const { tables, parents } = parsed;

  // colour the tables other tables point at, busiest first
  const ranked = [...parents.keys()].sort((a, b) => parents.get(b) - parents.get(a));
  const COLOR = new Map();
  ranked.forEach((n, i) => COLOR.set(n, PALETTE[i % PALETTE.length]));
  const colorOf = (n) => COLOR.get(n) || NEUTRAL;

  // group every table; anything missing from table-notes.json lands in a visible "new" group
  const groups = notes.groups.map((g) => ({ ...g }));
  const NEWKEY = '__new__';
  const byGroup = new Map(groups.map((g) => [g.key, []]));
  const unknown = [];
  for (const name of tables.keys()) {
    const note = notes.tables[name];
    const key = note && byGroup.has(note.group) ? note.group : NEWKEY;
    if (key === NEWKEY) {
      unknown.push(name);
      if (!byGroup.has(NEWKEY)) {
        groups.push({ key: NEWKEY, title: '১০ · নতুন টেবিল — table-notes.json-এ ব্যাখ্যা লেখা হয়নি' });
        byGroup.set(NEWKEY, []);
      }
    }
    byGroup.get(key).push(name);
  }
  const purposeOf = (n) =>
    (notes.tables[n] && notes.tables[n].purpose) ||
    '— এই টেবিলটা কেন আছে, prisma/erd/table-notes.json-এ লিখে দিন —';

  // ---- layout: tables stacked in balanced columns under each group heading
  const placed = new Map();
  const headings = [];
  let y = 60;
  for (const g of groups) {
    const names = byGroup.get(g.key);
    if (!names.length) continue;
    names.sort((a, b) => tables.get(b).cols.length - tables.get(a).cols.length);
    const cols = Math.min(NCOL, Math.max(1, names.length));
    headings.push({ title: g.title, x: 40, y });
    const top = y + HEAD_H;
    const colH = new Array(cols).fill(0);
    const slot = Array.from({ length: cols }, () => []);
    for (const n of names) {
      const i = colH.indexOf(Math.min(...colH));
      slot[i].push(n);
      colH[i] += HDR + tables.get(n).cols.length * ROW + GY;
    }
    slot.forEach((col, ci) => {
      let cy = top;
      for (const n of col) {
        const h = HDR + tables.get(n).cols.length * ROW;
        placed.set(n, { x: 40 + ci * (TW + GX), y: cy, h });
        cy += h + GY;
      }
    });
    y = top + (Math.max(...colH) - GY) + GROUP_GAP;
  }

  const o = [];
  let uid = 0;
  const nid = (p) => `${p}${++uid}`;
  o.push('<mxfile host="app.diagrams.net" type="device">');

  // =================== page 1: the diagram ===================
  o.push('  <diagram id="erd" name="ডেটাবেস টেবিল (রঙ দিয়ে সম্পর্ক)">');
  o.push(
    '    <mxGraphModel dx="1400" dy="900" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" ' +
      'arrows="1" fold="1" page="0" pageScale="1" pageWidth="1169" pageHeight="826" math="0" shadow="0" ' +
      'background="#FFFFFF">\n      <root>\n        <mxCell id="0" /><mxCell id="1" parent="0" />',
  );

  const LEGX = 40;
  const LEGY = -330;
  o.push(
    `        <mxCell id="legtitle" value="কীভাবে পড়বেন — তীর নেই, রঙই সম্পর্ক" style="text;html=0;align=left;` +
      `verticalAlign=middle;fontSize=26;fontStyle=1;fontColor=#000000;strokeColor=none;fillColor=none;" vertex="1" parent="1">\n` +
      `          <mxGeometry x="${LEGX}" y="${LEGY}" width="900" height="36" as="geometry" />\n        </mxCell>`,
  );
  const LEGTXT = [
    '• প্রতিটা বাক্স একটা টেবিল। ভেতরে তিনটা ঘর:  চাবি (PK / FK / U)  |  কলামের নাম  |  ডেটা টাইপ।',
    '• PK = এই সারির নিজের আইডি।   FK = অন্য টেবিলের আইডি।   U = ইউনিক, একই মান দুইবার হবে না।',
    '',
    '• যে টেবিলের দিকে অন্যরা ইশারা করে, তার হেডারে নিজের একটা রঙ আছে।',
    '• সেই টেবিলের আইডি যেখানেই FK হিসেবে ব্যবহার হয়েছে, সেই ঘরটা ঠিক একই রঙে ভরা।',
    '   অর্থাৎ — একটা রঙিন FK ঘর দেখলেই বুঝবেন, এটা ওই একই রঙের হেডারওয়ালা টেবিলের দিকে যাচ্ছে।',
    '',
    '• ধূসর হেডার = এই টেবিলের দিকে কেউ ইশারা করে না (পাতার মতো টেবিল)।',
    '• কোন টেবিল কেন আছে, তা নিচের দ্বিতীয় পাতায় (ট্যাব) বাংলায় লেখা আছে।',
    '',
    '• এই ছবিটা হাতে আঁকা নয় — schema.prisma থেকে বানানো। স্কিমা বদলালে  npm run erd  চালালেই নতুন হয়ে যাবে।',
  ].join('&#10;');
  o.push(
    `        <mxCell id="legbox" value="${LEGTXT}" style="rounded=0;whiteSpace=wrap;html=0;align=left;` +
      `verticalAlign=top;fillColor=#FFFFFF;strokeColor=#000000;fontSize=14;fontColor=#000000;spacingLeft=14;spacingTop=10;" vertex="1" parent="1">\n` +
      `          <mxGeometry x="${LEGX}" y="${LEGY + 48}" width="880" height="250" as="geometry" />\n        </mxCell>`,
  );

  o.push(
    `        <mxCell id="keytitle" value="রঙের তালিকা — কোন রঙ কোন টেবিলের" style="text;html=0;align=left;` +
      `verticalAlign=middle;fontSize=18;fontStyle=1;fontColor=#000000;strokeColor=none;fillColor=none;" vertex="1" parent="1">\n` +
      `          <mxGeometry x="${LEGX + 960}" y="${LEGY}" width="700" height="28" as="geometry" />\n        </mxCell>`,
  );
  ranked.forEach((name, i) => {
    const c = i % 3;
    const r = Math.floor(i / 3);
    o.push(
      `        <mxCell id="${nid('k')}" value="${esc(`${name}  (${parents.get(name)} জায়গায়)`)}" ` +
        `style="rounded=0;whiteSpace=wrap;html=0;fillColor=${colorOf(name)};strokeColor=#000000;fontSize=12;` +
        `fontColor=#000000;align=left;spacingLeft=8;" vertex="1" parent="1">\n` +
        `          <mxGeometry x="${LEGX + 960 + c * 240}" y="${LEGY + 40 + r * 28}" width="230" height="24" as="geometry" />\n        </mxCell>`,
    );
  });

  headings.forEach((h, i) => {
    o.push(
      `        <mxCell id="gh${i}" value="${esc(h.title)}" style="text;html=0;align=left;verticalAlign=middle;` +
        `fontSize=24;fontStyle=1;fontColor=#000000;strokeColor=none;fillColor=none;" vertex="1" parent="1">\n` +
        `          <mxGeometry x="${h.x}" y="${h.y}" width="900" height="34" as="geometry" />\n        </mxCell>`,
    );
  });

  const cellStyle = (fill, right, align, spacing, extra) =>
    `shape=partialRectangle;html=1;whiteSpace=wrap;connectable=0;overflow=hidden;fillColor=${fill};` +
    `strokeColor=#000000;top=0;left=0;bottom=0;right=${right};align=${align};spacingLeft=${spacing};` +
    `spacingRight=4;fontSize=10;fontColor=#000000;${extra}`;

  for (const [tname, pos] of placed) {
    const tid = `T_${tname}`;
    o.push(
      `        <mxCell id="${tid}" value="${esc(tname)}" style="shape=table;startSize=${HDR};container=1;` +
        `collapsible=0;childLayout=tableLayout;fixedRows=1;rowLines=1;columnLines=1;html=1;whiteSpace=wrap;` +
        `fillColor=${colorOf(tname)};strokeColor=#000000;strokeWidth=1;fontSize=12;fontStyle=1;fontColor=#000000;` +
        `align=center;verticalAlign=middle;" vertex="1" parent="1">\n` +
        `          <mxGeometry x="${pos.x}" y="${pos.y}" width="${TW}" height="${pos.h}" as="geometry" />\n        </mxCell>`,
    );
    let ry = HDR;
    tables.get(tname).cols.forEach((c, ci) => {
      const rid = `${tid}_r${ci}`;
      o.push(
        `        <mxCell id="${rid}" value="" style="shape=tableRow;horizontal=0;startSize=0;swimlaneHead=0;` +
          `swimlaneBody=0;fillColor=none;collapsible=0;dropTarget=0;points=[[0,0.5],[1,0.5]];` +
          `portConstraint=eastwest;top=0;left=0;right=0;bottom=0;" vertex="1" parent="${tid}">\n` +
          `          <mxGeometry y="${ry}" width="${TW}" height="${ROW}" as="geometry" />\n        </mxCell>`,
      );
      let mark = '';
      let fill = '#FFFFFF';
      let markDeco = '';
      let nameDeco = '';
      if (c.pk) {
        mark = 'PK';
        markDeco = 'fontStyle=1;';
        nameDeco = 'fontStyle=5;';
      } else if (c.fk) {
        mark = 'FK';
        fill = colorOf(c.fk);
        nameDeco = 'fontStyle=4;';
      } else if (c.uniq) {
        mark = 'U';
      }
      const cells = [
        [mark, CW_KEY, 0, fill, 'center', 2, markDeco],
        [c.name, CW_NAME, CW_KEY, fill, 'left', 5, nameDeco],
        [c.type, CW_TYPE, CW_KEY + CW_NAME, '#FFFFFF', 'left', 5, ''],
      ];
      cells.forEach(([val, cw, cx, cf, al, sl, extra], vi) => {
        o.push(
          `        <mxCell id="${rid}_c${vi}" value="${esc(val)}" style="${cellStyle(cf, vi === 2 ? 0 : 1, al, sl, extra)}" ` +
            `vertex="1" parent="${rid}">\n` +
            `          <mxGeometry x="${cx}" width="${cw}" height="${ROW}" as="geometry" />\n        </mxCell>`,
        );
      });
      ry += ROW;
    });
  }
  o.push('      </root>\n    </mxGraphModel>\n  </diagram>');

  // =================== page 2: why each table exists ===================
  o.push('  <diagram id="why" name="কোন টেবিল কেন আছে">');
  o.push(
    '    <mxGraphModel dx="1400" dy="900" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" ' +
      'arrows="1" fold="1" page="0" pageScale="1" pageWidth="1169" pageHeight="826" math="0" shadow="0" ' +
      'background="#FFFFFF">\n      <root>\n        <mxCell id="0" /><mxCell id="1" parent="0" />',
  );
  o.push(
    '        <mxCell id="wt" value="কোন টেবিল কেন আছে" style="text;html=0;align=left;fontSize=28;fontStyle=1;' +
      'fontColor=#000000;strokeColor=none;fillColor=none;" vertex="1" parent="1">\n' +
      '          <mxGeometry x="40" y="20" width="800" height="40" as="geometry" />\n        </mxCell>',
  );
  let wy = 80;
  const RW_N = 240;
  const RW_P = 900;
  for (const g of groups) {
    const names = byGroup.get(g.key);
    if (!names || !names.length) continue;
    o.push(
      `        <mxCell id="${nid('wh')}" value="${esc(g.title)}" style="text;html=0;align=left;verticalAlign=middle;` +
        `fontSize=20;fontStyle=1;fontColor=#000000;strokeColor=none;fillColor=none;" vertex="1" parent="1">\n` +
        `          <mxGeometry x="40" y="${wy}" width="900" height="34" as="geometry" />\n        </mxCell>`,
    );
    wy += 40;
    for (const name of [...names].sort()) {
      const p = purposeOf(name);
      const rh = Math.max(34, Math.ceil(p.length / 95) * 19 + 14);
      o.push(
        `        <mxCell id="${nid('wn')}" value="${esc(name)}" style="rounded=0;whiteSpace=wrap;html=0;align=left;` +
          `verticalAlign=middle;fillColor=${colorOf(name)};strokeColor=#000000;fontSize=13;fontStyle=1;` +
          `fontColor=#000000;spacingLeft=8;" vertex="1" parent="1">\n` +
          `          <mxGeometry x="40" y="${wy}" width="${RW_N}" height="${rh}" as="geometry" />\n        </mxCell>`,
      );
      o.push(
        `        <mxCell id="${nid('wp')}" value="${esc(p)}" style="rounded=0;whiteSpace=wrap;html=0;align=left;` +
          `verticalAlign=middle;fillColor=#FFFFFF;strokeColor=#000000;fontSize=12;fontColor=#000000;` +
          `spacingLeft=8;spacingRight=8;" vertex="1" parent="1">\n` +
          `          <mxGeometry x="${40 + RW_N}" y="${wy}" width="${RW_P}" height="${rh}" as="geometry" />\n        </mxCell>`,
      );
      wy += rh;
    }
    wy += 26;
  }
  o.push('      </root>\n    </mxGraphModel>\n  </diagram>');
  o.push('</mxfile>');

  return { xml: o.join('\n') + '\n', unknown, coloured: ranked.length };
}

// ----------------------------------------------------------------- main ----

function main() {
  // The schema is saved with Windows line endings; every block regex below looks for "{\n", so the
  // endings are normalised once here rather than in each pattern. Without it nothing matches and the
  // diagram comes out empty.
  const src = fs.readFileSync(SCHEMA, 'utf8').replace(/\r\n/g, '\n');
  const notes = JSON.parse(fs.readFileSync(NOTES, 'utf8'));
  const parsed = parseSchema(src);
  const { xml, unknown, coloured } = build(parsed, notes);

  const cols = [...parsed.tables.values()].reduce((a, t) => a + t.cols.length, 0);
  const summary = `${parsed.tables.size} টেবিল, ${cols} কলাম, ${parsed.fkCount} ফরেন কি, ${coloured} রঙিন`;

  if (CHECK) {
    const old = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (old !== xml) {
      console.error('✗ ER ডায়াগ্রাম স্কিমার সাথে মিলছে না।');
      console.error('  schema.prisma বদলেছে কিন্তু database-er-diagram.drawio বানানো হয়নি।');
      console.error('  ঠিক করতে চালান:  npm run erd    (তারপর ফাইলটা কমিট করুন)');
      process.exit(1);
    }
    console.log(`✓ ER ডায়াগ্রাম স্কিমার সাথে মিলছে (${summary})`);
    return;
  }

  fs.writeFileSync(OUT, xml, 'utf8');
  console.log(`✓ ER ডায়াগ্রাম লেখা হয়েছে: prisma/${path.basename(OUT)}  (${summary})`);
  if (unknown.length) {
    console.warn(`\n⚠  ${unknown.length}টা নতুন টেবিলের বাংলা ব্যাখ্যা নেই:`);
    for (const n of unknown) console.warn(`   - ${n}`);
    console.warn('   prisma/erd/table-notes.json-এ এদের group আর purpose লিখে আবার চালান।');
  }
}

main();
