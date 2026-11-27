// Browser-only: turns dropped/picked files, folders and archives into { path, bytes } entries.

const JUNK = (path) => path.split('/').some((p) => p.startsWith('.') || p === '__MACOSX' || p === 'Thumbs.db' || p === 'desktop.ini');

function isArchive(b) {
  return (
    (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)) || // zip
    (b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21) || // rar
    (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) || // 7z
    (b[0] === 0x1f && b[1] === 0x8b) || // gzip
    (b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68) || // bzip2
    (b[0] === 0xfd && b[1] === 0x37 && b[2] === 0x7a && b[3] === 0x58) || // xz
    (b.length > 262 && String.fromCharCode(...b.slice(257, 262)) === 'ustar')
  );
}

let archiveModule;
async function openArchive(file) {
  archiveModule ??= await import('../vendor/libarchive/libarchive.js');
  return archiveModule.Archive.open(file);
}

function flattenArchiveTree(node, prefix = '') {
  const out = [];
  for (const [name, value] of Object.entries(node)) {
    if (value instanceof File) out.push({ path: prefix + name, file: value });
    else if (value && typeof value === 'object') out.push(...flattenArchiveTree(value, `${prefix}${name}/`));
  }
  return out;
}

/**
 * sink: { entry({ path, bytes }), error(messageKey, params) }
 * path is the full logical path, archives included: "all.zip/Ivan.rar/Ivan/001-Film.srt".
 */
async function addFile(file, path, sink, depth = 0) {
  if (JUNK(path)) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isArchive(bytes) && depth < 4) {
    try {
      const archive = await openArchive(file);
      if (await archive.hasEncryptedData()) {
        sink.error('encrypted', { name: path });
        return;
      }
      const tree = await archive.extractFiles();
      for (const item of flattenArchiveTree(tree)) await addFile(item.file, `${path}/${item.path}`, sink, depth + 1);
    } catch (e) {
      sink.error('archiveError', { name: path, error: e?.message || String(e) });
    }
    return;
  }
  sink.entry({ path, bytes });
}

function readAllEntries(dirEntry) {
  const reader = dirEntry.createReader();
  return new Promise((resolve, reject) => {
    const all = [];
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) resolve(all);
      else { all.push(...batch); next(); }
    }, reject);
    next();
  });
}

const entryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

async function addEntry(entry, sink) {
  const path = entry.fullPath.replace(/^\//, '');
  if (JUNK(path)) return;
  if (entry.isDirectory) {
    for (const child of await readAllEntries(entry)) await addEntry(child, sink);
  } else {
    await addFile(await entryFile(entry), path, sink);
  }
}

/** From a drop event's DataTransfer (supports folders). Must be called synchronously in the drop handler. */
export async function collectFromDataTransfer(dt, sink) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const files = [...dt.files];
  if (entries.length) {
    for (const entry of entries) await addEntry(entry, sink);
  } else {
    await collectFromFileList(files, sink);
  }
}

/** From <input type=file> (with or without webkitdirectory). */
export async function collectFromFileList(files, sink) {
  for (const file of files) await addFile(file, file.webkitRelativePath || file.name, sink);
}
