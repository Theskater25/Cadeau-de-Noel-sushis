"use strict";

const form = document.querySelector("#unlock-form");
const passwordField = document.querySelector("#unlock-password");
const feedback = document.querySelector("#feedback");
const submitButton = form.querySelector('button[type="submit"]');

function showFeedback(message) {
  feedback.textContent = message;
  feedback.hidden = !message;
}

function decodeBase64(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

async function decryptGift(password, envelope) {
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: decodeBase64(envelope.salt), iterations: envelope.iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decodeBase64(envelope.iv) },
    key,
    decodeBase64(envelope.data),
  );
  return {
    markup: new TextDecoder().decode(decrypted),
    key,
    photos: envelope.photos || [],
  };
}

function installPhotoPreviews() {
  const photoUrls = new WeakMap();
  document.querySelectorAll(".photo-slot input[type='file']").forEach(input => {
    const slot = input.closest(".photo-slot");
    const image = slot.querySelector("img");
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file || !file.type.startsWith("image/")) return;
      const previousUrl = photoUrls.get(input);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      const imageUrl = URL.createObjectURL(file);
      photoUrls.set(input, imageUrl);
      image.src = imageUrl;
      image.hidden = false;
      slot.dataset.hasPhoto = "true";
    });
  });
  return photoUrls;
}

function installBuiltPhotos(key, photos, photoUrls) {
  const images = new Map([...document.querySelectorAll(".photo-slot img[data-photo]")]
    .map(image => [Number(image.dataset.photo.match(/^photo-(\d+)\./)?.[1]), image])
    .filter(([number]) => Number.isInteger(number)));
  const records = new Map(photos.map(photo => [photo.number, photo]));
  const loading = new Set();
  const loaded = new Set();

  async function loadPhoto(number) {
    if (loaded.has(number) || loading.has(number)) return;
    const image = images.get(number);
    const record = records.get(number);
    if (!image || !record) return;
    loading.add(number);

    try {
      const url = new URL(`photos/photo-${number}.bin`, document.baseURI);
      const response = await fetch(url);
      if (!response.ok) throw new Error("Photo chiffrée introuvable");
      const encrypted = await response.arrayBuffer();
      const decrypted = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decodeBase64(record.iv) },
        key,
        encrypted,
      );
      const imageUrl = URL.createObjectURL(new Blob([decrypted], { type: record.mime }));
      const input = image.closest(".photo-slot").querySelector("input[type='file']");
      image.src = imageUrl;
      image.hidden = false;
      image.closest(".photo-slot").dataset.hasPhoto = "true";
      if (input) photoUrls.set(input, imageUrl);
      loaded.add(number);
    } catch (error) {
      console.error(`Impossible de charger la photo ${number}.`, error);
    } finally {
      loading.delete(number);
    }
  }

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const image = entry.target.querySelector("img[data-photo]");
        const number = Number(image?.dataset.photo.match(/^photo-(\d+)\./)?.[1]);
        if (Number.isInteger(number)) loadPhoto(number);
      }
    }, { rootMargin: "180px" });

    for (const number of records.keys()) {
      const image = images.get(number);
      const slot = image?.closest(".photo-slot");
      if (slot) observer.observe(slot);
    }
  } else {
    for (const number of records.keys()) loadPhoto(number);
  }
}

function installMusicPlayer() {
  const audio = document.querySelector("#background-music");
  const playButton = document.querySelector("#play-music");
  const musicStatus = document.querySelector("#music-status");
  const volumeControl = document.querySelector("#music-volume");
  const musicName = "Wash — Bon Iver";

  volumeControl.addEventListener("input", () => { audio.volume = Number(volumeControl.value); });
  audio.volume = Number(volumeControl.value);

  playButton.addEventListener("click", async () => {
    if (audio.paused) {
      try {
        await audio.play();
      } catch {
        musicStatus.textContent = "Impossible de lire la musique. Recharge la page et réessaie.";
      }
    } else {
      audio.pause();
    }
  });

  audio.addEventListener("play", () => {
    playButton.textContent = "Mettre en pause";
    playButton.setAttribute("aria-pressed", "true");
    musicStatus.textContent = `${musicName} · lecture en boucle`;
  });
  audio.addEventListener("pause", () => {
    playButton.textContent = "Écouter la musique";
    playButton.setAttribute("aria-pressed", "false");
    musicStatus.textContent = `${musicName} · en pause`;
  });
  audio.addEventListener("error", () => {
    musicStatus.textContent = "Le fichier audio est introuvable ou ne peut pas être lu.";
  });

  audio.play().catch(() => {
    musicStatus.textContent = "Le navigateur bloque le démarrage automatique. Appuie sur « Écouter la musique ».";
  });
}

function openGift(gift) {
  const template = document.createElement("template");
  template.innerHTML = gift.markup;
  if (!template.content.querySelector(".gift-frame")) throw new Error("Invalid gift content");

  const container = document.querySelector("#gift-container");
  container.replaceChildren(template.content);
  container.hidden = false;
  document.querySelector("#lock-screen").hidden = true;
  document.body.classList.remove("is-locked");

  const photoUrls = installPhotoPreviews();
  installBuiltPhotos(gift.key, gift.photos, photoUrls);
  installMusicPlayer();
  document.querySelector("#lock-site").addEventListener("click", () => window.location.reload());
  document.querySelector("#play-music").focus({ preventScroll: true });
}

if (window.crypto?.subtle) {
  submitButton.disabled = false;
} else {
  showFeedback("Le déverrouillage fonctionne sur la version HTTPS du site.");
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (submitButton.disabled) return;
  submitButton.disabled = true;
  showFeedback("");

  try {
    const envelope = JSON.parse(document.querySelector("#gift-envelope").textContent);
    if (envelope.status !== "ready") {
      showFeedback("La version protégée n’est pas encore préparée. Il faudra lancer le script de publication avant de la mettre sur GitHub.");
      return;
    }
    openGift(await decryptGift(passwordField.value, envelope));
    passwordField.value = "";
  } catch (error) {
    showFeedback(error.name === "OperationError"
      ? "Ce mot de passe ne permet pas d’ouvrir le cadeau. Réessaie."
      : "Le cadeau ne peut pas être ouvert. Recharge la page et réessaie.");
    passwordField.select();
  } finally {
    submitButton.disabled = false;
  }
});

