const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const projectRoot = path.resolve(__dirname, '..');
const outputDir = path.join(projectRoot, 'dist');
const manifestPath = path.join(projectRoot, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const zipName = `feed-genie-v${manifest.version}.zip`;
const zipPath = path.join(outputDir, zipName);

const includePaths = [
  'manifest.json',
  'background',
  'content',
  'icons',
  'offscreen',
  'popup',
  'shared',
  'node_modules/@huggingface/transformers/dist',
  'node_modules/onnxruntime-web/dist'
];

function assertExists(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Required path is missing: ${relativePath}`);
  }
}

function addPath(zip, relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  const stat = fs.statSync(absolutePath);

  if (stat.isDirectory()) {
    zip.addLocalFolder(absolutePath, relativePath);
    return;
  }

  zip.addLocalFile(absolutePath, path.dirname(relativePath), path.basename(relativePath));
}

function main() {
  includePaths.forEach(assertExists);

  fs.mkdirSync(outputDir, { recursive: true });
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  const zip = new AdmZip();
  includePaths.forEach((relativePath) => addPath(zip, relativePath));
  zip.writeZip(zipPath);

  console.log(`Created ${path.relative(projectRoot, zipPath)}`);
}

main();
