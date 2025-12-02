//let mic;
let mic;
let boxes = [];
let forms = [];           // array of created circle-forms (each form has its boxes)
let audioHistory = [];    // {t, level} circular history of last N ms
// scale these by 2 so canvas is twice as large but proportions remain identical
let size = 5; let cols, rows;
let margin = 50; let scl = 50; let speed = 0.05;
let startButton; // added
let resetButton;
let pauseButton;
let audioStarted = false;
let paused = false;            // added: pause state
const FORM_INTERVAL_MS = 5000;
let lastFormTime = 0;

// performance tuning
const TARGET_FRAMERATE = 30;   // lower FPS helps with heavy scenes
const UPDATE_SKIP = 2;         // update physics every N frames (1 = every frame)
const MAX_FORMS = Infinity;    // no cap on stored forms (preserve all for long runtime)
const MAX_BOXES_PER_FORM = 1500; // downsample a generated form if it exceeds this

// in-memory window: keep only this many ms of recent forms live (others persisted to disk)
const MEMORY_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
// IndexedDB handle (initialized in setup)
window._formsMetaDB = null;
window._useIndexedDB = false;

let lastRefreshTime = 0; // added: track last disk->memory refresh
let loadMinutesInput, loadButton; // UI to load past N minutes
let autoRefreshCheckbox, refreshIntervalInput; // new UI: auto-refresh toggle + interval

// in-memory grid cache for faster per-form loops
let gridX = [];
let gridY = [];

function setup() {
  createCanvas(800, 800, WEBGL);
  frameRate(TARGET_FRAMERATE);
  pixelDensity(1);
  initMetaDB(); // initialize disk persistence (async, uses fallback)
  mic = new p5.AudioIn();
  // mic.start(); // moved to user gesture
  cols = floor((width - margin*2)/size);
  rows = floor((height - margin*2)/size);
  // build grid coordinate caches to avoid repeated arithmetic inside tight loops
  gridX.length = cols;
  for (let i = 0; i < cols; i++) {
    gridX[i] = -width / 2 + margin + size / 2 + i * size;
  }
  gridY.length = rows;
  for (let j = 0; j < rows; j++) {
    gridY[j] = -height / 2 + margin + size / 2 + j * size;
  }
  // ensure sensible defaults for stack trackers
  window._lastFormCenterZ = window._lastFormCenterZ || 0;
  window._lastFormThickness = window._lastFormThickness || 0;

  // create a single UI panel and stack controls to prevent overlap
  const uiPanel = createDiv().id('uiPanel');
  uiPanel.position(8, 8);
  uiPanel.style('background', 'rgba(0,0,0,0.65)');
  uiPanel.style('color', '#fff');
  uiPanel.style('padding', '8px');
  uiPanel.style('border-radius', '6px');
  uiPanel.style('font-family', 'monospace');
  uiPanel.style('line-height', '1.4');
  uiPanel.style('max-width', `${min(width, 760)}px`);

  // row: primary controls (Start / Reset / Pause)
  const rowPrimary = createDiv().parent(uiPanel).style('margin-bottom', '6px');
  // startButton will be created below and parented into this panel; leave placeholder
  // load input/button row
  const rowLoad = createDiv().parent(uiPanel).style('margin-bottom', '6px');
  createSpan('Load past (min):').parent(rowLoad).style('margin-right', '6px');
  loadMinutesInput = createInput('2').parent(rowLoad).style('width', '48px').attribute('title', 'Minutes to load from disk');
  loadButton = createButton('Load Past N Minutes').parent(rowLoad).style('margin-left', '8px');
  loadButton.attribute('title', 'Rebuild and display saved forms from the past N minutes.');
  loadButton.mousePressed(() => {
    const mins = parseFloat(loadMinutesInput.value()) || 2;
    loadAndRebuildMeta({ keepMs: mins * 60 * 1000 });
  });

  // row: auto-refresh controls
  const rowAuto = createDiv().parent(uiPanel).style('margin-bottom', '6px');
  createSpan('Auto Refresh:').parent(rowAuto).style('margin-right', '8px');
  autoRefreshCheckbox = createCheckbox('', true).parent(rowAuto);
  autoRefreshCheckbox.attribute('title', 'Toggle automatic refresh of recent forms from disk.');
  autoRefreshCheckbox.changed(() => {
    window._autoRefreshEnabled = autoRefreshCheckbox.checked();
  });
  createSpan('Refresh interval (s):').parent(rowAuto).style('margin-left', '12px').style('margin-right', '6px');
  refreshIntervalInput = createInput('5').parent(rowAuto).style('width', '48px');
  refreshIntervalInput.attribute('title', 'Seconds between automatic refreshes (minimum 1s).');
  refreshIntervalInput.input(() => {
    const s = parseFloat(refreshIntervalInput.value());
    window._refreshIntervalMs = (isFinite(s) && s > 0) ? Math.max(1000, s * 1000) : FORM_INTERVAL_MS;
  });
  // default values
  window._autoRefreshEnabled = autoRefreshCheckbox.checked();
  window._refreshIntervalMs = FORM_INTERVAL_MS;

  // small help text explaining controls (compact)
  createDiv('Controls: Start Audio | Reset Forms | Pause — use Load Past N Minutes or enable Auto Refresh.').parent(uiPanel).style('color', '#ddd').style('font-size', '12px');

  // store panel reference for later parenting of primary buttons
  window.__uiPanel = uiPanel;

  // initial circle params (kept from your current logic)
  const baseRadius = min(width, height) / 2 - margin; // original available radius
  const areaFraction = 1 / 8; // base fraction you used previously
  const targetReduction = 1 / 8; // you wanted further reduction
  const finalAreaFraction = areaFraction * targetReduction; // ~1/64 of canvas area
  // these are kept as defaults in case you want an initial sample immediately
  window._circleBaseRadius = baseRadius;
  window._finalAreaFraction = finalAreaFraction;
  window.waveHeightScale = finalAreaFraction; // fallback global

  // place the first cluster in top-left as before (we will generate forms later)
  const radius = baseRadius * Math.sqrt(finalAreaFraction);
  // store form radius and starting center so we can step to the right when generating
  window._formRadius = radius;
  // restore explicit start at top-left and initialize current placement
  window._startCircleX = -width/2 + margin + window._formRadius;
  window._startCircleY = -height/2 + margin + window._formRadius;
  window.currentCircleCenterX = window._startCircleX;
  window.currentCircleCenterY = window._startCircleY;

  // z offset per form when stacking (controls depth spacing)
  // track last placed form center Z and thickness so faces touch exactly
  window._lastFormCenterZ = 0;
  window._lastFormThickness = 0;

  // user gesture button to allow microphone (required by browsers)
  startButton = createButton('Start Audio');
  startButton.parent(window.__uiPanel);
  startButton.mousePressed(() => {
    userStartAudio().then(() => {
      mic.start();
      audioStarted = true;
      startButton.remove();
      lastFormTime = millis(); // start timing for the first 5s window
      // try to resume audio context for some browsers
      if (getAudioContext && getAudioContext().state !== 'running') {
        getAudioContext().resume();
      }
    }).catch((e) => {
      console.error('userStartAudio failed', e);
    });
  });

  // reset button to clear all generated forms and history
  resetButton = createButton('Reset Forms');
  resetButton.parent(window.__uiPanel);
  resetButton.mousePressed(() => {
    forms = [];
    audioHistory = [];
    // reset placement
    window.currentCircleCenterX = window._startCircleX;
    window.currentCircleCenterY = window._startCircleY;
    // reset stacking state
    window._lastFormCenterZ = 0;
    window._lastFormThickness = 0;
  });

  // pause/resume button
  pauseButton = createButton('Pause');
  pauseButton.parent(window.__uiPanel);
  pauseButton.mousePressed(() => {
    paused = !paused;
    pauseButton.html(paused ? 'Resume' : 'Pause');
  });
}

function draw() {
  background(0);
  orbitControl();

  // sample mic each frame and maintain 5s history
  let vol = 0;
  const now = millis();

  if (audioStarted && mic && !paused) {
    vol = mic.getLevel();
    audioHistory.push({t: now, level: vol});
    // prune history older than 5 seconds
    const cutoff = now - FORM_INTERVAL_MS;
    while (audioHistory.length && audioHistory[0].t < cutoff) {
      audioHistory.shift();
    }
  }

  // every 5s create a new circle form based on the previous 5s of audio
  if (!paused && audioStarted && (now - lastFormTime) >= FORM_INTERVAL_MS) {
    // create form; createFormFromHistory now computes Z so forms stack without overlap
    createFormFromHistory(window.currentCircleCenterX, window.currentCircleCenterY);
    lastFormTime = now;

    // refresh in-memory set from disk so we only keep recent forms (last MEMORY_WINDOW_MS)
    // only run if auto-refresh enabled and the configured interval has elapsed
    if (window._autoRefreshEnabled && (millis() - lastRefreshTime >= (window._refreshIntervalMs || FORM_INTERVAL_MS))) {
      refreshInMemoryFromDisk();
      lastRefreshTime = millis();
    }

    // do NOT advance XY; every new form is stacked above the last
  }

  // update & display all forms' boxes (flat)
  const doUpdate = (!paused) && (frameCount % UPDATE_SKIP === 0);
  for (let f = 0, fl = forms.length; f < fl; f++) {
    const form = forms[f];
    // skip empty form (no boxes) safely
    if (!form.boxes) continue;
    // cache boxes length to avoid repeated property lookups
    for (let k = 0, kl = form.boxes.length; k < kl; k++) {
      const b = form.boxes[k];
      if (doUpdate) {
        b.amplify = vol; // still keep per-box amplify for any small visual response if used
        b.update();
      }
      b.display();
    }
  }
}

// create a circular form using audioHistory (last 5s) to shape radius & waveScale
function createFormFromHistory(centerX, centerY) {
    // copy recent history
    const hist = audioHistory.slice();
    if (hist.length === 0) return;

    // compute RMS of history for wave scale
    let sumSq = 0;
    for (let i = 0; i < hist.length; i++) sumSq += hist[i].level * hist[i].level;
    const rms = Math.sqrt(sumSq / hist.length);

    // build angular bins from history to modulate radius per angle
    const ANGLE_BINS = 32;
    const binAvgs = new Array(ANGLE_BINS).fill(0);
    const binCounts = new Array(ANGLE_BINS).fill(0);

    // map each history sample to a bin using its index -> gives time-varying shape
    for (let i = 0; i < hist.length; i++) {
      const idx = floor(map(i, 0, hist.length, 0, ANGLE_BINS));
      binAvgs[idx] += hist[i].level;
      binCounts[idx] += 1;
    }
    for (let b = 0; b < ANGLE_BINS; b++) {
      if (binCounts[b] > 0) binAvgs[b] /= binCounts[b];
      else binAvgs[b] = 0;
    }

    // smooth bin values with a small circular kernel to remove sharp seams
    // reuse one temporary array for both passes to reduce allocations
    const sm = new Array(ANGLE_BINS);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < ANGLE_BINS; i++) {
        const prev = (i - 1 + ANGLE_BINS) % ANGLE_BINS;
        const next = (i + 1) % ANGLE_BINS;
        sm[i] = binAvgs[prev] * 0.25 + binAvgs[i] * 0.5 + binAvgs[next] * 0.25;
      }
      for (let i = 0; i < ANGLE_BINS; i++) binAvgs[i] = sm[i];
    }

    // normalize binAvgs to 0..1 so angleScaleFactor has visible effect
    let maxBin = 0;
    for (let i = 0; i < ANGLE_BINS; i++) if (binAvgs[i] > maxBin) maxBin = binAvgs[i];
    if (maxBin > 0) {
      for (let i = 0; i < ANGLE_BINS; i++) binAvgs[i] = binAvgs[i] / maxBin;
    }

    // base radius and final area fraction (use preserved globals)
    const baseRadius = window._circleBaseRadius;
    const finalAreaFraction = window._finalAreaFraction;
    // original stored small form radius (keeps density). We'll scale that by waveScale
    const baseFormRadius = window._formRadius;

    // create boxes densely inside the circle, but modulate the effective radius per angle
    const sampleStep = 1; // keep dense packing
    const angleScaleFactor = 2.0; // how much the bin averages perturb the radius
    const formBoxes = [];

    // compute a waveScale from RMS that can grow large for loud input (remove small fixed multiplier)
    const SENSITIVITY = 60; // keep your sensitivity tune here
    const waveScaleRaw = Math.pow(1 + rms * SENSITIVITY, 1.15); // aggressive growth with loudness
    const waveScale = max(0.01, waveScaleRaw);
    // effective radius for this form is the stored base radius scaled by waveScale (removes previous small cap)
    const radius = baseFormRadius * waveScale;

    // thickness (depth) of this form's boxes (boxes' size in Z)
    const thickness = max(1, size * waveScale);
    // compute new center Z so this form's front face touches the previous form's front face
    // assume previous front face is at lastCenterZ + lastThickness/2
    let newCenterZ;
    if (forms.length === 0) {
      newCenterZ = 0;
    } else {
      // place this form in front of the last: move forward by half of last thickness + half of this thickness
      newCenterZ = window._lastFormCenterZ + (window._lastFormThickness + thickness) / 2;
    }

    // cache locals for performance
    const localCols = cols;
    const localRows = rows;
    const localGridX = gridX;
    const localGridY = gridY;
    for (let i = 0; i < localCols; i += sampleStep) {
      const x = localGridX[i];
      for (let j = 0; j < localRows; j += sampleStep) {
        const y = localGridY[j];
         // angle relative to the chosen circle center
         const ang = atan2(y - centerY, x - centerX); // -PI..PI
         // robust wrapped fractional bin lookup + linear interpolation
         let binF = map(ang, -PI, PI, 0, ANGLE_BINS); // fractional index
         // wrap into [0, ANGLE_BINS)
         binF = binF % ANGLE_BINS;
         if (binF < 0) binF += ANGLE_BINS;
         const i0 = Math.floor(binF);
         const i1 = (i0 + 1) % ANGLE_BINS;
         const frac = binF - i0;
         const v0 = binAvgs[i0] || 0;
         const v1 = binAvgs[i1] || 0;
         const binVal = lerp(v0, v1, frac);
         // perturb radius at this angle
         const localRadius = radius * (1 + binVal * angleScaleFactor);
         const d = dist(x, y, centerX, centerY);
         if (d <= localRadius) {
           const baseZ = newCenterZ; // stack depth applied to each box in this form
           const angle = map(d, 0, localRadius, 0, TWO_PI*2);
           // pass the computed waveScale (based on RMS) as the per-form size scale.
           // This produces much larger circles for louder audio and removes the previous multiplier cap.
           const b = new Box(x, y, baseZ, angle, scl, speed, waveScale);
           formBoxes.push(b);
         }
       }
     }

    // push the newly generated form
    const formObj = {
      // keep boxes in memory initially
      boxes: formBoxes,
      createdAt: millis(),
      centerX: centerX,
      centerY: centerY,
      centerZ: newCenterZ,
      thickness: thickness,
      // minimal metadata for later reconstruction
      meta: { centerX, centerY, centerZ: newCenterZ, thickness, waveScale, // include bins if you saved them
              createdAt: millis() }
    };
    forms.push(formObj);

    // persist minimal metadata to disk (IndexedDB preferred)
    saveMetaToDisk(formObj.meta);

    // NOTE: do NOT free boxes here — refreshInMemoryFromDisk will prune older forms from memory,
    // keeping only the last MEMORY_WINDOW_MS worth. This preserves immediate visibility of new form.

    // update stacking trackers so next form touches this one
    window._lastFormCenterZ = newCenterZ;
    window._lastFormThickness = thickness;

    // optional: log count for debug
    console.log('Created form boxes:', formBoxes.length, 'rms:', rms.toFixed(4), 'centerX:', centerX);
 }

function initMetaDB() {
  if (!window.indexedDB) {
    console.warn('IndexedDB unavailable — using localStorage fallback for form metadata');
    window._useIndexedDB = false;
    return;
  }
  const req = indexedDB.open('formsMetaDB', 1);
  req.onupgradeneeded = (e) => {
    const db = e.target.result;
    if (!db.objectStoreNames.contains('forms')) {
      db.createObjectStore('forms', { keyPath: 'id', autoIncrement: true });
    }
  };
  req.onsuccess = (e) => {
    window._formsMetaDB = e.target.result;
    window._useIndexedDB = true;
    console.log('formsMetaDB ready');
  };
  req.onerror = () => {
    console.warn('IndexedDB init failed — using localStorage fallback');
    window._useIndexedDB = false;
  };
}

// save minimal meta to disk (IndexedDB preferred, localStorage fallback)
function saveMetaToDisk(meta) {
  try {
    if (window._useIndexedDB && window._formsMetaDB) {
      const tx = window._formsMetaDB.transaction('forms', 'readwrite');
      const store = tx.objectStore('forms');
      store.add(Object.assign({ savedAt: Date.now() }, meta));
      tx.oncomplete = () => {};
      tx.onerror = () => { console.warn('IndexedDB write failed'); };
    } else {
      const key = 'savedFormsMeta';
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      saved.push(Object.assign({ savedAt: Date.now() }, meta));
      localStorage.setItem(key, JSON.stringify(saved));
    }
  } catch (e) {
    console.warn('saveMetaToDisk failed', e);
  }
}

// load all saved meta from disk (returns a Promise)
function loadAllMetaFromDisk() {
  return new Promise((resolve) => {
    if (window._useIndexedDB && window._formsMetaDB) {
      const tx = window._formsMetaDB.transaction('forms', 'readonly');
      const store = tx.objectStore('forms');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } else {
      try {
        const key = 'savedFormsMeta';
        const saved = JSON.parse(localStorage.getItem(key) || '[]');
        resolve(saved);
      } catch (e) {
        resolve([]);
      }
    }
  });
}

// prune in-memory forms to keep only the last MEMORY_WINDOW_MS
function pruneInMemoryForms() {
  const cutoff = millis() - MEMORY_WINDOW_MS;
  // keep forms whose createdAt >= cutoff
  forms = forms.filter(f => (f.createdAt || 0) >= cutoff);
}

// Rebuild boxes for a saved form meta (deterministic reconstruction).
// meta must contain: centerX, centerY, centerZ, waveScale, (optional) bins array (length ANGLE_BINS)
function rebuildFormBoxesFromMeta(meta) {
  if (!meta) return [];
  const ANGLE_BINS = 32;
  const sampleStep = 1;
  const angleScaleFactor = 2.0;
  const baseFormRadius = window._formRadius;
  const radius = baseFormRadius * meta.waveScale;
  const bins = meta.bins || new Array(ANGLE_BINS).fill(0); // if absent, shape is circular
  // if bins present, assume they were normalized already
  const boxes = [];
  // use cached grids and local references to speed up the reconstruction loop
  const localGridX = gridX;
  const localGridY = gridY;
  const localCols = cols;
  const localRows = rows;
  for (let i = 0; i < localCols; i += sampleStep) {
    const x = localGridX[i];
    for (let j = 0; j < localRows; j += sampleStep) {
      const y = localGridY[j];
       const ang = atan2(y - meta.centerY, x - meta.centerX);
       // wrapped fractional bin lookup + interpolation
       let binF = map(ang, -PI, PI, 0, ANGLE_BINS) % ANGLE_BINS;
       if (binF < 0) binF += ANGLE_BINS;
       const i0 = Math.floor(binF);
       const i1 = (i0 + 1) % ANGLE_BINS;
       const frac = binF - i0;
       const v0 = bins[i0] || 0;
       const v1 = bins[i1] || 0;
       const binVal = lerp(v0, v1, frac);
       const localRadius = radius * (1 + binVal * angleScaleFactor);
       const d = dist(x, y, meta.centerX, meta.centerY);
       if (d <= localRadius) {
         const angle = map(d, 0, localRadius, 0, TWO_PI*2);
         boxes.push(new Box(x, y, meta.centerZ, angle, scl, speed, meta.waveScale));
       }
     }
   }
   return boxes;
}

// Load all saved meta from disk and (optionally) reconstruct only those within memoryWindowMs.
// call loadAndRebuildMeta({keepMs: MEMORY_WINDOW_MS}) from console or add a UI button.
function loadAndRebuildMeta(opts = { keepMs: MEMORY_WINDOW_MS }) {
  loadAllMetaFromDisk().then((saved) => {
    if (!saved || !saved.length) {
      console.log('No saved meta found');
      return;
    }
    const now = Date.now();
    const keepCutoff = opts.keepMs ? (now - opts.keepMs) : 0;
    // saved entries have savedAt (or createdAt if using older code); adapt as needed
    const toRebuild = saved
      .filter(m => (m.savedAt || m.createdAt || 0) >= keepCutoff)
      .sort((a,b) => (a.savedAt || a.createdAt || 0) - (b.savedAt || b.createdAt || 0)); // chronological

    // clear current forms and inject rebuilt forms
    forms = [];

    // recompute stacking sequentially so forms do not all overlap
    let prevCenterZ = 0;
    let prevThickness = 0;

    for (let i = 0; i < toRebuild.length; i++) {
      const meta = toRebuild[i];
      // map disk meta fields -> expected meta shape if necessary
      const thickness = meta.thickness || Math.max(1, size * (meta.waveScale || 1));
      const newCenterZ = (i === 0)
        ? 0
        : (prevCenterZ + (prevThickness + thickness) / 2);
      prevCenterZ = newCenterZ;
      prevThickness = thickness;

      const formMeta = {
        centerX: meta.centerX,
        centerY: meta.centerY,
        centerZ: newCenterZ,
        waveScale: meta.waveScale,
        bins: meta.bins || null,
        thickness: thickness,
        createdAt: meta.savedAt || meta.createdAt || Date.now()
      };

      const boxes = rebuildFormBoxesFromMeta(formMeta);
      forms.push({ boxes, createdAt: formMeta.createdAt, centerX: formMeta.centerX, centerY: formMeta.centerY, centerZ: formMeta.centerZ, thickness: formMeta.thickness, meta: formMeta });
    }
    // avoid immediate auto-refresh from overwriting this manual load:
    lastRefreshTime = millis();
    // short suppression window so auto-refresh won't immediately call refreshInMemoryFromDisk
    window._suppressAutoRefreshUntil = millis() + (window._refreshIntervalMs || FORM_INTERVAL_MS);
    console.log('Rebuilt forms from disk:', forms.length);
  });
}

// refresh in-memory forms by loading saved metadata and rebuilding only last MEMORY_WINDOW_MS
function refreshInMemoryFromDisk() {
  // if a manual load just occurred, don't immediately overwrite it
  if (window._suppressAutoRefreshUntil && millis() < window._suppressAutoRefreshUntil) return;

  loadAllMetaFromDisk().then((saved) => {
    if (!saved || !saved.length) {
      // nothing saved yet
      return;
    }
    const now = Date.now();
    const cutoff = now - MEMORY_WINDOW_MS;
    // saved entries have savedAt (or createdAt if using older code)
    const toRebuild = saved.filter(m => (m.savedAt || m.createdAt || 0) >= cutoff);
    // sort by time ascending so stacking matches creation order
    toRebuild.sort((a,b) => (a.savedAt || a.createdAt || 0) - (b.savedAt || b.createdAt || 0));

    // clear current in-memory forms and rebuild from disk (only recent ones)
    forms = [];

    // recompute stacking sequentially to avoid overlap
    let prevCenterZ = 0;
    let prevThickness = 0;

    for (let i = 0; i < toRebuild.length; i++) {
      const meta = toRebuild[i];
      const thickness = meta.thickness || Math.max(1, size * (meta.waveScale || 1));
      const newCenterZ = (i === 0)
        ? 0
        : (prevCenterZ + (prevThickness + thickness) / 2);
      prevCenterZ = newCenterZ;
      prevThickness = thickness;

      const formMeta = {
        centerX: meta.centerX,
        centerY: meta.centerY,
        centerZ: newCenterZ,
        waveScale: meta.waveScale,
        bins: meta.bins || null,
        thickness: thickness,
        createdAt: meta.savedAt || meta.createdAt || Date.now()
      };
      const boxes = rebuildFormBoxesFromMeta(formMeta);
      forms.push({ boxes, createdAt: formMeta.createdAt, centerX: formMeta.centerX, centerY: formMeta.centerY, centerZ: formMeta.centerZ, thickness: formMeta.thickness, meta: formMeta });
      // maintain stacking trackers consistent with rebuilt set
      window._lastFormCenterZ = formMeta.centerZ;
      window._lastFormThickness = formMeta.thickness;
    }
    console.log('Refreshed in-memory forms from disk:', forms.length);
  });
}

// OPTIONAL: If you want exact shape replays, save binAvgs when creating a form.
// Inside createFormFromHistory, after computing binAvgs and smoothing, add bins to meta:
//    formObj.meta = { centerX, centerY, centerZ: newCenterZ, thickness, waveScale, bins: binAvgs.slice() }
// That preserves per-angle modulation so rebuildFormBoxesFromMeta will reproduce the original shape exactly.