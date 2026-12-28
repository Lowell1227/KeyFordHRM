import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ServiceUnavailableException } from '@nestjs/common';

type PdfDict = Record<string, unknown>;
type NameHit = { name: string; offset: number };
type XrefEntry = { ref: string; object: string; generation: string; offset: number };

const runFile = promisify(execFile);
const ACTIVE_NAMES = new Set([
  '/JavaScript', '/JS', '/Launch', '/EmbeddedFile', '/EmbeddedFiles', '/EF', '/Encrypt',
  '/AA', '/XFA', '/RichMedia', '/FileAttachment', '/Movie', '/Sound', '/3D',
]);
const EXTERNAL_ACTIONS = new Set(['/GoToR', '/GoToE', '/SubmitForm', '/ImportData', '/Rendition']);
const IMAGE_FILTERS = new Set(['/DCTDecode', '/FlateDecode', '/JPXDecode']);
const DESTINATION_ARGUMENTS: Record<string, number> = {
  '/Fit': 0, '/FitB': 0, '/FitH': 1, '/FitBH': 1, '/FitV': 1, '/FitBV': 1, '/FitR': 4, '/XYZ': 3,
};
let activeInspections = 0;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException('PDF 校验服务暂不可用，请稍后重试');
}

function hasOwn(record: PdfDict, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function dict(value: unknown): PdfDict | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as PdfDict : undefined;
}

async function inspectPdf(path: string, args: string[], maxBuffer = 8 * 1024 * 1024): Promise<Buffer | undefined> {
  const options = ['--suppress-recovery', ...args, path];
  try {
    const linux = process.platform === 'linux';
    const { stdout } = await runFile(
      linux ? '/usr/bin/prlimit' : 'qpdf',
      linux ? ['--as=268435456', '--cpu=4', '--', '/usr/bin/qpdf', ...options] : options,
      {
        encoding: 'buffer', timeout: 5000, killSignal: 'SIGKILL', maxBuffer, windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C' },
      },
    );
    return stdout;
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOSPC' || code === 127 || code === 126) throw unavailable();
    // Warnings, invalid structures and resource-limit failures are not accepted.
    return undefined;
  }
}

function dereference(objects: PdfDict, value: unknown): unknown {
  return typeof value === 'string' && /^\d+ \d+ R$/.test(value) ? dict(objects['obj:' + value])?.value : value;
}

function isClickableAddress(address: string, allowBareEmail: boolean): boolean {
  // Some exporters leave one carriage return at the very end of an absolute web link.
  if (address.endsWith('\r') && /^https?:\/\/[^/\\?#]/i.test(address) && !address.includes('\\')) {
    address = address.slice(0, -1);
  }
  if (!address || /[\x00-\x20\x7f-\x9f]/.test(address)) return false;
  // A bare email attached to a page link must be a single ASCII token, with no
  // document base URI, path separators, percent escapes or action parameters.
  if (allowBareEmail && address.length <= 254 &&
      /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(address)) return true;

  try {
    const url = new URL(address);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function clickableLinks(objects: PdfDict, pages: Set<string>, allowBareEmail: boolean) {
  const links = new Set<PdfDict>();
  const actions = new Set<PdfDict>();
  for (const page of pages) {
    const pageObject = dict(dereference(objects, page));
    const annotations = dereference(objects, pageObject?.['/Annots']);
    if (!Array.isArray(annotations)) continue;
    for (const reference of annotations) {
      const link = dict(dereference(objects, reference));
      if (link?.['/Subtype'] !== '/Link') continue;
      const action = dict(dereference(objects, link['/A']));
      if (action?.['/S'] !== '/URI' || hasOwn(action, '/Next') || action['/IsMap'] === true) continue;
      const encoded = action['/URI'];
      if (typeof encoded !== 'string') continue;
      const address = encoded.startsWith('u:') ? encoded.slice(2)
        : /^b:(?:[0-9a-f]{2})+$/i.test(encoded) ? Buffer.from(encoded.slice(2), 'hex').toString('latin1') : '';
      if (!isClickableAddress(address, allowBareEmail)) continue;
      links.add(link);
      actions.add(action);
    }
  }
  return { links, actions };
}

function containsRestrictedStructure(objects: PdfDict, pages: Set<string>, catalog: PdfDict): boolean {
  const { links, actions } = clickableLinks(objects, pages, !hasOwn(catalog, '/URI'));
  const values = Object.values(objects);
  while (values.length) {
    const value = values.pop();
    if (typeof value === 'string' && ACTIVE_NAMES.has(value)) return true;
    if (Array.isArray(value)) {
      for (const item of value) values.push(item);
    }
    const record = dict(value);
    if (!record) continue;
    // External stream sources are distinct from links that contain plain text.
    const streamDict = dict(dict(record.stream)?.dict);
    if (streamDict && ['/F', '/FFilter', '/FDecodeParms'].some(key => hasOwn(streamDict, key))) return true;
    if (typeof record['/S'] === 'string' && EXTERNAL_ACTIONS.has(record['/S'])) return true;
    // Retain ordinary hyperlinks that require a deliberate click on a page.
    if (record['/S'] === '/URI' && !actions.has(record)) return true;
    if (dict(dereference(objects, record['/A']))?.['/S'] === '/URI' && !links.has(record)) return true;
    for (const [key, item] of Object.entries(record)) {
      if (ACTIVE_NAMES.has(key) || (key === '/OpenAction' && record !== catalog)) return true;
      values.push(item);
    }
  }
  return false;
}

function isInternalDestination(value: unknown, pages: Set<string>): boolean {
  if (!Array.isArray(value) || typeof value[0] !== 'string' || !pages.has(value[0]) ||
      typeof value[1] !== 'string' || !hasOwn(DESTINATION_ARGUMENTS, value[1])) return false;
  const view = value[1];
  return value.length === DESTINATION_ARGUMENTS[view] + 2 &&
    value.slice(2).every(item => (view !== '/FitR' && item === null) || (typeof item === 'number' && Number.isFinite(item)));
}

function restrictedNameHits(bytes: string): NameHit[] {
  const hits: NameHit[] = [];
  const raw = /\/(?:JavaScript|Launch|EmbeddedFile|Encrypt|OpenAction)\b|\/JS(?=[\x00-\x20\x7f()<>\[\]{}/%#]|$)/g;
  for (const match of bytes.matchAll(raw)) {
    hits.push({ name: match[0], offset: match.index! });
    if (hits.length > 16) return hits;
  }
  for (const match of bytes.matchAll(/\/([A-Za-z0-9#]{1,36})(?=[\x00-\x20\x7f()<>\[\]{}/%]|$)/g)) {
    if (!match[1].includes('#')) continue;
    const name = '/' + match[1].replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (ACTIVE_NAMES.has(name) || name === '/OpenAction') hits.push({ name, offset: match.index! });
    if (hits.length > 16) return hits;
  }
  return hits;
}

async function areImagePayloadHits(path: string, buffer: Buffer, objects: PdfDict, hits: NameHit[]): Promise<boolean> {
  if (hits.length > 16 || hits.some(hit => hit.name !== '/JS')) return false;
  const listing = await inspectPdf(path, ['--show-xref']);
  if (!listing) return false;
  const offsets: XrefEntry[] = [];
  for (const line of listing.toString('ascii').split(/\r?\n/).filter(Boolean)) {
    const entry = /^(\d+)\/(\d+): uncompressed; offset = (\d+)$/.exec(line);
    if (!entry) {
      if (/^\d+\/\d+: compressed; stream = \d+, index = \d+$/.test(line)) continue;
      return false;
    }
    const offset = Number(entry[3]);
    if (!Number.isSafeInteger(offset) || offset >= buffer.length) return false;
    offsets.push({ ref: 'obj:' + entry[1] + ' ' + entry[2] + ' R', object: entry[1], generation: entry[2], offset });
  }
  offsets.sort((a, b) => a.offset - b.offset);
  const byImage = new Map<XrefEntry, { hits: NameHit[]; end: number }>();
  for (const hit of hits) {
    const next = offsets.findIndex(entry => entry.offset > hit.offset);
    const entry = offsets[(next < 0 ? offsets.length : next) - 1];
    if (!entry) return false;
    const group = byImage.get(entry) ?? { hits: [], end: next < 0 ? buffer.length : offsets[next].offset };
    group.hits.push(hit);
    byImage.set(entry, group);
    if (byImage.size > 4) return false;
  }

  for (const [entry, group] of byImage) {
    const image = dict(dict(dict(objects[entry.ref])?.stream)?.dict);
    const filter = image?.['/Filter'];
    const filters = Array.isArray(filter) ? filter : [filter];
    if (image?.['/Subtype'] !== '/Image' || !filters.length ||
        filters.some(name => typeof name !== 'string' || !IMAGE_FILTERS.has(name))) return false;
    const payload = await inspectPdf(path, ['--show-object=' + entry.object + ',' + entry.generation, '--raw-stream-data'], buffer.length);
    if (!payload?.length) return false;
    const head = buffer.toString('latin1', entry.offset, Math.min(group.end, entry.offset + 65536));
    if (!head.startsWith(entry.object + ' ' + entry.generation + ' obj') &&
        !new RegExp('^' + entry.object + '\\s+' + entry.generation + '\\s+obj\\b').test(head)) return false;
    const starts: number[] = [];
    for (const marker of head.matchAll(/>>[\x00\t\n\f\r ]*stream(?:\r\n|\n|\r)/g)) {
      const start = entry.offset + marker.index! + marker[0].length;
      const end = start + payload.length;
      if (end > group.end || !group.hits.every(hit => hit.offset >= start && hit.offset + hit.name.length <= end)) continue;
      if (!buffer.subarray(start, end).equals(payload)) continue;
      if (/^[\x00\t\n\f\r ]*endstream[\x00\t\n\f\r ]+endobj(?:[\x00\t\n\f\r %]|$)/.test(buffer.toString('latin1', end, end + 96))) {
        starts.push(start);
      }
    }
    if (starts.length !== 1) return false;
  }
  return true;
}

/** Check the parser's object graph without decoding image streams or evaluating PDF actions. */
export async function hasSafeResumePdfStructure(buffer: Buffer): Promise<boolean> {
  if (activeInspections >= 2) throw new ServiceUnavailableException('PDF 校验繁忙，请稍后重试');
  activeInspections++;
  let folder: string | undefined;
  let path: string | undefined;
  try {
    try {
      folder = await mkdtemp(join(tmpdir(), 'hrm-resume-pdf-'));
      path = join(folder, 'resume.pdf');
      await writeFile(path, buffer, { flag: 'wx', mode: 0o600 });
    } catch { throw unavailable(); }
    const output = await inspectPdf(path, [
      '--json=2', '--json-key=qpdf', '--json-key=pages', '--json-key=encrypt',
      '--json-stream-data=none', '--decode-level=none',
    ]);
    if (!output) return false;
    let parsed: PdfDict | undefined;
    try { parsed = dict(JSON.parse(output.toString('utf8'))); } catch { return false; }
    if (!parsed || dict(parsed.encrypt)?.encrypted !== false || !Array.isArray(parsed.qpdf) ||
        parsed.qpdf.length !== 2 || dict(parsed.qpdf[0])?.jsonversion !== 2 || !Array.isArray(parsed.pages) ||
        !parsed.pages.length) return false;
    const objects = dict(parsed.qpdf[1]);
    if (!objects || Object.keys(objects).length > 20000) return false;
    const trailer = dict(dict(objects.trailer)?.value);
    const root = trailer?.['/Root'];
    if (typeof root !== 'string') return false;
    const catalog = dict(dict(objects['obj:' + root])?.value);
    if (catalog?.['/Type'] !== '/Catalog') return false;
    const pages = new Set<string>();
    for (const page of parsed.pages) {
      const ref = dict(page)?.object;
      if (typeof ref !== 'string' || dict(dict(objects['obj:' + ref])?.value)?.['/Type'] !== '/Page') return false;
      pages.add(ref);
    }
    const open = hasOwn(catalog, '/OpenAction');
    if (open && !isInternalDestination(catalog['/OpenAction'], pages)) return false;
    if (containsRestrictedStructure(objects, pages, catalog)) return false;

    const hits = restrictedNameHits(buffer.toString('latin1'));
    const openHits = hits.filter(hit => hit.name === '/OpenAction');
    if (openHits.length && (!open || openHits.length !== 1)) return false;
    const otherHits = hits.filter(hit => hit.name !== '/OpenAction');
    return !otherHits.length || await areImagePayloadHits(path, buffer, objects, otherHits);
  } finally {
    try {
      if (path) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw unavailable(); });
      if (folder) await rmdir(folder);
    } finally { activeInspections--; }
  }
}
