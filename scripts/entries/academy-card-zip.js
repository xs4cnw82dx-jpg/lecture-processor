// Only needed when a browser would block a burst of separate picture downloads.
import { zipSync } from 'fflate';

window.XpedCardZip = async files => {
  const entries = {};
  for (const file of files) entries[file.name] = new Uint8Array(await file.arrayBuffer());
  // JPEGs are already compressed.
  return new File([zipSync(entries, { level: 0 })], 'xped.zip', { type: 'application/zip' });
};
