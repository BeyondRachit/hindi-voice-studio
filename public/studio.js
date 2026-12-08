const el = id => document.getElementById(id);
const engine = el("engine");
const model = el("model");
const speaker = el("speaker");
const style = el("style");
const script = el("script");
const player = el("player");
const upload = el("upload");
const fileHint = "Paste Hindi or Roman Hindi, or import a UTF-8 .txt file.";
const models = [
  ["gemini-3.8-flash-lite-tts", "Gemini 3.8 Flash-Lite TTS"],
  ["gemini-3.8-flash-tts", "Gemini 3.8 Flash TTS"],
];
const voices = [["Puck", "Puck"], ["Kore", "Kore"], ["Charon", "Charon"]];
const sampleScript = "नमस्ते! एक मिनट रुकिए, गहरी साँस लीजिए, और फिर आराम से शुरुआत कीजिए।";
let resultUrl = null;
let busy = false;
let online = false;

function options(select, items) {
  select.replaceChildren(...items.map(([value, label]) => new Option(label, value)));
}

function countWords() {
  const text = script.value.trim();
  el("downloadScript").disabled = !text;
  const count = text ? text.split(/\s+/u).length : 0;
  el("count").textContent = count + (count === 1 ? " word" : " words") + " · " + script.value.length + "/5000";
}

function feedback(id, message, isError = false) {
  const node = el(id);
  node.textContent = message;
  node.classList.toggle("error", isError);
  node.classList.remove("loading");
}

function showError(id, error) {
  feedback(id, error.message, true);
  if (error.solution) {
    const next = document.createElement("p");
    next.textContent = error.solution;
    el(id).append(next);
  }
  if (error.code) {
    const code = document.createElement("code");
    code.textContent = error.code;
    el(id).append(code);
  }
}

function showProgress(id, label) {
  const node = el(id);
  feedback(id, "");
  node.classList.add("loading");
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  const elapsed = document.createElement("span");
  elapsed.className = "elapsed";
  elapsed.setAttribute("aria-hidden", "true");
  elapsed.textContent = "0s";
  node.append(spinner, document.createTextNode(label), elapsed);
  const start = performance.now();
  const timer = setInterval(() => {
    elapsed.textContent = Math.floor((performance.now() - start) / 1000) + "s";
  }, 1000);
  return () => clearInterval(timer);
}

function setBusy(busy) {
  for (const id of ["draftBtn", "renderBtn", "uploadBtn", "clear", "sampleScript", "engine", "model", "speaker", "style"]) {
    el(id).disabled = busy || (!online && ["draftBtn", "renderBtn"].includes(id));
  }
  script.readOnly = busy;
}

function autoGenerate() {
  if (online && el("autoRender").checked && script.value.trim()) el("voice-form").requestSubmit();
}

async function importText(file) {
  if (!file || busy) return;
  if (!/\.txt$/i.test(file.name) || file.size > 24000) {
    feedback("draftStatus", "Choose a .txt file with up to 5,000 characters.", true);
    return;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", {fatal: true}).decode(await file.arrayBuffer()).trim();
  } catch {
    feedback("draftStatus", "Save the file as UTF-8 plain text and try again.", true);
    return;
  }
  if (busy) return;
  if (!text || text.length > script.maxLength || text.includes("\u0000")) {
    feedback("draftStatus", "The file must contain between 1 and 5,000 characters of plain text.", true);
    return;
  }
  if (script.value.trim() && !window.confirm("Replace the current script with this text file?")) return;
  script.value = text;
  el("fileName").textContent = file.name;
  countWords();
  feedback("draftStatus", "Text file loaded.");
  autoGenerate();
}

async function google(path, data) {
  const key = el("accessToken").value.trim();
  if (!key) throw new Error("Enter your own Gemini API key.");
  let result;
  try {
    result = await fetch("https://generativelanguage.googleapis.com/v1beta/" + path, {
      method: "POST",
      headers: {"Content-Type": "application/json", "x-goog-api-key": key},
      body: JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(100000),
    });
  } catch {
    throw Object.assign(new Error("Could not reach Gemini."), {
      code: "CONNECTION_ERROR", solution: "Check your internet connection and retry.",
    });
  }
  if (!result.ok) {
    const quota = result.status === 429;
    const access = [400, 401, 403, 404].includes(result.status);
    throw Object.assign(new Error(quota ? "Gemini quota or rate limit reached." : "Gemini could not complete the request."), {
      code: "GEMINI_HTTP_" + result.status,
      solution: quota ? "Wait for the rate limit or daily quota to reset." :
        access ? "Verify your key, model access and project quota in Google AI Studio." : "Retry in a moment.",
    });
  }
  return result.json();
}

async function request(path, data) {
  if (path === "/api/draft") {
    const response = await google("models/gemini-3.8-flash:generateContent", {
      systemInstruction: {parts: [{text: "Write only 90–110 words of spoken Hindi in Devanagari for a 40–50 second short. Open with a specific hook, tell one clear cause-and-effect story and pay off the hook in the ending. Preserve dates, places and source facts and leave out unsupported claims. Use short sentences and no headings or notes."}]},
      contents: [{parts: [{text: JSON.stringify(data)}]}],
      generationConfig: {maxOutputTokens: 2400},
    });
    const script = (response.candidates?.[0]?.content?.parts ?? []).filter(part => !part.thought).map(part => part.text ?? "").join("").trim();
    if (!script || script.length > 5000) throw new Error("Gemini returned no usable script. Try a clearer topic.");
    return Response.json({script, words: script.split(/\s+/u).length});
  }
  const styles = {warm: "Warm conversational delivery", calm: "Calm and steady", upbeat: "Lively Hindi narrator with expressive pauses"};
  const response = await google("interactions", {
    model: data.model, store: false,
    input: [{type: "user_input", content: [{type: "text", text: data.script,
      annotations: [{type: "speech_metadata", style: styles[data.style] + ". Read Roman Hindi with natural Hindi pronunciation."}]}]}],
    response_format: {type: "audio"},
    generation_config: {speech_config: [{voice: data.voice}]},
  });
  const encoded = response.steps?.filter(step => step.type === "model_output")
    .flatMap(step => step.content ?? []).findLast(part => part.type === "audio")?.data;
  if (!encoded) throw new Error("Gemini returned no audio. Try a shorter script or the other voice model.");
  const audio = atob(encoded);
  if (audio.slice(0, 4) !== "RIFF" || audio.slice(8, 12) !== "WAVE") throw new Error("Gemini did not return a WAV file.");
  return new Response(Uint8Array.from(audio, char => char.charCodeAt(0)), {headers: {"Content-Type": "audio/wav"}});
}

function playTrack(src, label) {
  player.src = src;
  player.hidden = false;
  el("trackName").textContent = label;
}

function updateStatus() {
  online = Boolean(el("accessToken").value.trim());
  el("routerStatus").classList.toggle("ready", online);
  el("routerStatus").textContent = online ? "Key entered" : "Enter your Gemini API key";
  setBusy(busy);
}

el("accessToken").addEventListener("input", updateStatus);
script.addEventListener("input", countWords);
el("uploadBtn").addEventListener("click", () => upload.click());
upload.addEventListener("change", async () => {
  const [file] = upload.files;
  upload.value = "";
  await importText(file);
});
script.addEventListener("paste", event => {
  const pasted = event.clipboardData?.getData("text/plain");
  if (!pasted || busy) return;
  event.preventDefault();
  const text = pasted.replace(/\r\n?/g, "\n");
  const length = script.value.length - (script.selectionEnd - script.selectionStart) + text.length;
  if (length > script.maxLength) {
    feedback("draftStatus", "Paste up to 5,000 characters. For a longer script, split it at a paragraph break.", true);
    return;
  }
  script.setRangeText(text, script.selectionStart, script.selectionEnd, "end");
  el("fileName").textContent = fileHint;
  countWords();
  feedback("draftStatus", "");
  autoGenerate();
});
script.addEventListener("keydown", event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!busy) el("voice-form").requestSubmit();
  }
});
el("sampleScript").addEventListener("click", () => {
  if (script.value.trim() && !window.confirm("Replace the current narration with the sample?")) return;
  script.value = sampleScript;
  el("fileName").textContent = fileHint;
  countWords();
  script.focus();
});
el("clear").addEventListener("click", () => {
  if (script.value.trim() && !window.confirm("Clear the current narration?")) return;
  script.value = "";
  el("fileName").textContent = fileHint;
  countWords();
  script.focus();
});
el("copy").addEventListener("click", async () => {
  if (!script.value.trim()) return;
  try {
    await navigator.clipboard.writeText(script.value);
    feedback("draftStatus", "Narration copied.");
  } catch {
    feedback("draftStatus", "Clipboard unavailable. Select and copy the text manually.", true);
  }
});

el("downloadScript").addEventListener("click", () => {
  const narration = script.value.trim();
  if (!narration) return;
  const url = URL.createObjectURL(new Blob([narration + "\n"], {type: "text/plain;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "narration.txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});

el("draft-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  if (script.value.trim() && !window.confirm("Replace the current narration with a new draft?")) return;
  busy = true;
  setBusy(true);
  const stopProgress = showProgress("draftStatus", "Drafting your script…");
  try {
    const result = await request("/api/draft", {topic: el("topic").value.trim(), facts: el("facts").value.trim()});
    const payload = await result.json();
    script.value = payload.script;
    el("fileName").textContent = fileHint;
    countWords();
    feedback("draftStatus", "Draft ready · " + payload.words + " words · target 40–50 seconds.");
  } catch (error) {
    showError("draftStatus", error);
  } finally {
    stopProgress();
    busy = false;
    setBusy(false);
  }
});

el("voice-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  if (!script.value.trim()) {
    feedback("renderStatus", "Enter narration text first.", true);
    script.focus();
    return;
  }
  busy = true;
  setBusy(true);
  const stopProgress = showProgress("renderStatus", "Generating WAV…");
  const label = model.selectedOptions[0].text + " · " + speaker.value;
  try {
    const response = await request("/api/render", {
      script: script.value.trim(), model: model.value, voice: speaker.value, style: style.value,
    });
    const newUrl = URL.createObjectURL(await response.blob());
    playTrack(newUrl, label);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = newUrl;
    const filename = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
    for (const id of ["download", "downloadWav"]) {
      const link = el(id);
      link.href = resultUrl;
      link.download = filename || "voiceover.wav";
      link.textContent = "Download WAV";
      link.hidden = false;
    }
    feedback("renderStatus", "WAV ready in Playback.");
  } catch (error) {
    showError("renderStatus", error);
  } finally {
    stopProgress();
    busy = false;
    setBusy(false);
  }
});

options(model, models);
options(speaker, voices);
el("engineHint").textContent = "Hindi and Roman Hindi narration. Your key stays in this tab and is sent to Google for generation.";
countWords();
setBusy(false);
updateStatus();

