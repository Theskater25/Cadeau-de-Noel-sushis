import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { randomBytes, webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "docs");
const iterations = 600_000;
const encoder = new TextEncoder();
const input = createInterface({ input: process.stdin, output: process.stdout });

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function askForPassword() {
  const first = await input.question("Choisis un mot de passe unique pour le cadeau (12 caractères minimum) : ");
  const second = await input.question("Répète-le pour vérifier : ");
  if (first.length < 12) throw new Error("Choisis une phrase de passe d’au moins 12 caractères.");
  if (first.length > 128) throw new Error("La phrase de passe doit faire 128 caractères maximum.");
  if (first !== second) throw new Error("Les deux mots de passe ne correspondent pas.");
  return first;
}

function letterMarkup(text) {
  const divider = /^---\s*$/m;
  const dividerMatch = text.match(divider);
  const withoutGuide = dividerMatch ? text.slice(dividerMatch.index + dividerMatch[0].length) : text;
  const startsWithGuide = withoutGuide.trim().startsWith("Écris ta lettre ici.");
  const clean = startsWithGuide ? "" : withoutGuide.trim();
  const paragraphs = clean
    .split(/\r?\n(?:[ \t]*\r?\n)+/)
    .map(paragraph => paragraph.trim())
    .filter(Boolean)
    .map(paragraph => `<p>${escapeHtml(paragraph).replace(/\r?\n/g, "<br>")}</p>`);

  if (paragraphs.length === 0) {
    paragraphs.push("<p>Ta lettre apparaîtra ici après que tu l’auras écrite dans le fichier lettre.txt.</p>");
  }
  paragraphs.push('<p class="letter-signoff">Je t’embrasse fort ♡</p>');
  return paragraphs.join("\n");
}

function imageType(filename) {
  const extension = path.extname(filename).toLowerCase();
  return ({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
  })[extension];
}

async function preparePhotos(markup) {
  const directory = path.join(root, "photos");
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  let result = markup;
  const photos = [];

  for (let number = 1; number <= 17; number += 1) {
    const filename = entries.find(entry => entry.isFile()
      && new RegExp(`^photo-${number}\\.(jpg|jpeg|png|webp|gif)$`, "i").test(entry.name))?.name;
    if (!filename) continue;

    const mime = imageType(filename);
    const bytes = await readFile(path.join(directory, filename));
    photos.push({ number, mime, bytes });
  }
  return { markup: result, photos };
}

async function protectContent(markup, photos, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const material = await webcrypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const encrypted = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(markup));
  const encryptedPhotos = await Promise.all(photos.map(async photo => {
    const photoIv = randomBytes(12);
    const bytes = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv: photoIv }, key, photo.bytes);
    return {
      number: photo.number,
      mime: photo.mime,
      iv: photoIv.toString("base64"),
      bytes: Buffer.from(bytes),
    };
  }));
  return {
    envelope: {
      status: "ready",
      iterations,
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      data: Buffer.from(encrypted).toString("base64"),
      photos: encryptedPhotos.map(({ number, mime, iv: photoIv }) => ({ number, mime, iv: photoIv })),
    },
    encryptedPhotos,
  };
}

try {
  const password = await askForPassword();
  const [shell, privateMarkup, letter] = await Promise.all([
    readFile(path.join(root, "index.html"), "utf8"),
    readFile(path.join(root, "gift-content.html"), "utf8"),
    readFile(path.join(root, "lettre.txt"), "utf8").catch(() => ""),
  ]);

  if (!privateMarkup.includes("<!--LETTER_TEXT-->")) {
    throw new Error("Le repère de la lettre manque dans gift-content.html.");
  }
  const withLetter = privateMarkup.replace("<!--LETTER_TEXT-->", letterMarkup(letter));
  const { markup, photos } = await preparePhotos(withLetter);
  const { envelope, encryptedPhotos } = await protectContent(markup, photos, password);
  const envelopeTag = `<script type="application/json" id="gift-envelope">${JSON.stringify(envelope)}</script>`;
  const builtShell = shell.replace(
    /<script type="application\/json" id="gift-envelope">[\s\S]*?<\/script>/,
    envelopeTag,
  );
  if (builtShell === shell) throw new Error("L’emplacement du message chiffré est introuvable dans index.html.");

  await mkdir(output, { recursive: true });
  const photoOutput = path.join(output, "photos");
  await mkdir(photoOutput, { recursive: true });
  const previousPhotos = await readdir(photoOutput, { withFileTypes: true }).catch(() => []);
  await Promise.all(previousPhotos
    .filter(entry => entry.isFile() && /^photo-\d+\.bin$/i.test(entry.name))
    .map(entry => unlink(path.join(photoOutput, entry.name))));
  await Promise.all([
    writeFile(path.join(output, "index.html"), builtShell, "utf8"),
    copyFile(path.join(root, "style.css"), path.join(output, "style.css")),
    copyFile(path.join(root, "script.js"), path.join(output, "script.js")),
    copyFile(path.join(root, "Bon Iver - Wash..mp3"), path.join(output, "Bon Iver - Wash..mp3")),
    writeFile(path.join(output, ".nojekyll"), "", "utf8"),
    ...encryptedPhotos.map(photo => writeFile(path.join(photoOutput, `photo-${photo.number}.bin`), photo.bytes)),
  ]);

  console.log("Version protégée créée dans docs/.");
  console.log("Les photos chiffrées sont séparées dans docs/photos/ pour rester sous la limite par fichier de GitHub.");
  console.log("Pour la publier, sélectionne la branche principale et le dossier /docs dans GitHub Pages.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  input.close();
}

