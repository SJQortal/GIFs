/**
 * Client-side GIF shrink for the GIFs Q-App.
 * Files already under 2 MB are left alone. Larger ones are re-encoded
 * with the gentlest settings that fit just under the limit.
 */
(function (global) {
  const HARD_MAX = 2 * 1024 * 1024;
  const INPUT_MAX = 16 * 1024 * 1024;
  const VIDEO_INPUT_MAX = 32 * 1024 * 1024;
  const MAX_CLIP_SEC = 8;
  const CLIP_FPS = 10;

  function buildStrategies(srcW, srcH) {
    const maxSide = Math.max(srcW, srcH, 1);
    const dims = [
      maxSide,
      Math.round(maxSide * 0.94),
      Math.round(maxSide * 0.88),
      Math.round(maxSide * 0.8),
      Math.min(maxSide, 720),
      Math.min(maxSide, 640),
      Math.min(maxSide, 560),
      Math.min(maxSide, 480),
      Math.min(maxSide, 400),
    ];
    const strategies = [];
    const seen = new Set();
    for (let i = 0; i < dims.length; i++) {
      const dim = Math.max(64, dims[i]);
      if (seen.has(dim)) continue;
      seen.add(dim);
      strategies.push({ maxDim: dim, colors: 256, minDelay: 20, skip: 1 });
    }
    strategies.push({ maxDim: Math.min(maxSide, 480), colors: 192, minDelay: 30, skip: 1 });
    strategies.push({ maxDim: Math.min(maxSide, 420), colors: 160, minDelay: 40, skip: 1 });
    strategies.push({ maxDim: Math.min(maxSide, 360), colors: 128, minDelay: 50, skip: 2 });
    return strategies;
  }

  function buildVideoStrategies(srcW, srcH) {
    const maxSide = Math.max(srcW, srcH, 1);
    const start = Math.min(maxSide, 480);
    return [
      { maxDim: start, colors: 256, minDelay: 100, skip: 1 },
      { maxDim: Math.min(start, 420), colors: 224, minDelay: 100, skip: 1 },
      { maxDim: Math.min(start, 360), colors: 192, minDelay: 110, skip: 1 },
      { maxDim: Math.min(start, 320), colors: 160, minDelay: 120, skip: 2 },
      { maxDim: Math.min(start, 280), colors: 128, minDelay: 130, skip: 2 },
    ];
  }

  function isVideoFile(file) {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return (
      type === 'video/mp4' ||
      type === 'video/quicktime' ||
      type === 'video/webm' ||
      name.endsWith('.mp4') ||
      name.endsWith('.m4v') ||
      name.endsWith('.mov') ||
      name.endsWith('.webm')
    );
  }

  function gifNameFrom(file) {
    const base = String(file.name || 'clip').replace(/\.[a-z0-9]+$/i, '');
    return (base || 'clip') + '.gif';
  }

  function yieldUi() {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function readU16(bytes, i) {
    return bytes[i] | (bytes[i + 1] << 8);
  }

  function readScreenSize(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (
      bytes.length < 13 ||
      bytes[0] !== 0x47 ||
      bytes[1] !== 0x49 ||
      bytes[2] !== 0x46
    ) {
      return null;
    }
    const width = readU16(bytes, 6);
    const height = readU16(bytes, 8);
    if (!width || !height) return null;
    return { width, height };
  }

  function copyRgba(data) {
    return new Uint8ClampedArray(data);
  }

  function putRgba(ctx, rgba, width, height) {
    const image = ctx.createImageData(width, height);
    image.data.set(rgba);
    ctx.putImageData(image, 0, 0);
  }

  function lzwDecode(minCodeSize, data, expected) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    const output = new Uint8Array(expected);
    const dict = new Array(4096);
    let codeSize = minCodeSize + 1;
    let codeMask = (1 << codeSize) - 1;
    let nextCode = eoi + 1;
    let binary = 0;
    let bits = 0;
    let dataPos = 0;
    let written = 0;
    let last = null;

    function initDict() {
      for (let i = 0; i < clear; i++) dict[i] = [i];
      nextCode = eoi + 1;
      codeSize = minCodeSize + 1;
      codeMask = (1 << codeSize) - 1;
      last = null;
    }

    initDict();
    while (written < expected) {
      while (bits < codeSize) {
        if (dataPos >= data.length) return output;
        binary |= data[dataPos++] << bits;
        bits += 8;
      }
      const code = binary & codeMask;
      binary >>>= codeSize;
      bits -= codeSize;
      if (code === clear) {
        initDict();
        continue;
      }
      if (code === eoi) break;
      let entry;
      if (code < nextCode && dict[code]) {
        entry = dict[code];
      } else if (last && code === nextCode) {
        entry = last.concat(last[0]);
      } else {
        break;
      }
      for (let i = 0; i < entry.length && written < expected; i++) {
        output[written++] = entry[i];
      }
      if (last && nextCode < 4096) {
        dict[nextCode++] = last.concat(entry[0]);
        if (nextCode > codeMask && codeSize < 12) {
          codeSize++;
          codeMask = (1 << codeSize) - 1;
        }
      }
      last = entry;
    }
    return output;
  }

  function deinterlace(pixels, width) {
    const height = pixels.length / width;
    const dest = new Uint8Array(pixels.length);
    const rows = [
      { start: 0, step: 8 },
      { start: 4, step: 8 },
      { start: 2, step: 4 },
      { start: 1, step: 2 },
    ];
    let src = 0;
    for (let p = 0; p < rows.length; p++) {
      for (let y = rows[p].start; y < height; y += rows[p].step) {
        dest.set(pixels.subarray(src, src + width), y * width);
        src += width;
      }
    }
    return dest;
  }

  function parseGif(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
    const ver = String.fromCharCode(bytes[3], bytes[4], bytes[5]);
    if (sig !== 'GIF' || (ver !== '87a' && ver !== '89a')) {
      throw new Error('That file is not a GIF.');
    }
    const width = readU16(bytes, 6);
    const height = readU16(bytes, 8);
    const packed = bytes[10];
    const gctFlag = packed & 0x80;
    const gctSize = 1 << ((packed & 7) + 1);
    let pos = 13;
    let gct = null;
    if (gctFlag) {
      gct = bytes.subarray(pos, pos + gctSize * 3);
      pos += gctSize * 3;
    }

    const frames = [];
    let gce = null;
    let loop = 0;

    function readSubBlocks() {
      const parts = [];
      let total = 0;
      while (pos < bytes.length) {
        const size = bytes[pos++];
        if (!size) break;
        parts.push(bytes.subarray(pos, pos + size));
        total += size;
        pos += size;
      }
      const out = new Uint8Array(total);
      let o = 0;
      for (let i = 0; i < parts.length; i++) {
        out.set(parts[i], o);
        o += parts[i].length;
      }
      return out;
    }

    while (pos < bytes.length) {
      const b = bytes[pos++];
      if (b === 0x3b) break;
      if (b === 0x21) {
        const label = bytes[pos++];
        if (label === 0xf9) {
          pos++;
          const p = bytes[pos++];
          const delayCs = readU16(bytes, pos);
          pos += 2;
          const transIndex = bytes[pos++];
          pos++;
          gce = {
            disposal: (p >> 2) & 7,
            delay: Math.max(20, (delayCs || 10) * 10),
            transparent: p & 1 ? transIndex : -1,
          };
        } else if (label === 0xff) {
          const block = readSubBlocks();
          if (
            block.length >= 14 &&
            String.fromCharCode.apply(null, block.subarray(0, 11)) ===
              'NETSCAPE2.0'
          ) {
            loop = block[12] | (block[13] << 8);
          }
        } else {
          readSubBlocks();
        }
        continue;
      }
      if (b !== 0x2c) continue;
      const left = readU16(bytes, pos);
      const top = readU16(bytes, pos + 2);
      const fw = readU16(bytes, pos + 4);
      const fh = readU16(bytes, pos + 6);
      const ip = bytes[pos + 8];
      pos += 9;
      let table = gct;
      if (ip & 0x80) {
        const lctSize = 1 << ((ip & 7) + 1);
        table = bytes.subarray(pos, pos + lctSize * 3);
        pos += lctSize * 3;
      }
      const minCode = bytes[pos++];
      const lzw = readSubBlocks();
      let indices = lzwDecode(minCode, lzw, fw * fh);
      if (ip & 0x40) indices = deinterlace(indices, fw);
      frames.push({
        left,
        top,
        width: fw,
        height: fh,
        indices,
        table,
        delay: gce ? gce.delay : 100,
        disposal: gce ? gce.disposal : 1,
        transparent: gce ? gce.transparent : -1,
      });
      gce = null;
    }
    if (!frames.length) throw new Error('Could not read frames from that GIF.');
    return { width, height, frames, loop };
  }

  function compositeFrames(parsed) {
    const { width, height, frames } = parsed;
    const out = [];
    const canvas = new Uint8ClampedArray(width * height * 4);
    const backup = new Uint8ClampedArray(width * height * 4);

    function clearRect(x, y, w, h) {
      for (let row = 0; row < h; row++) {
        const yy = y + row;
        if (yy < 0 || yy >= height) continue;
        for (let col = 0; col < w; col++) {
          const xx = x + col;
          if (xx < 0 || xx >= width) continue;
          const i = (yy * width + xx) * 4;
          canvas[i] = 0;
          canvas[i + 1] = 0;
          canvas[i + 2] = 0;
          canvas[i + 3] = 0;
        }
      }
    }

    for (let f = 0; f < frames.length; f++) {
      const frame = frames[f];
      if (frame.disposal === 3) backup.set(canvas);
      for (let row = 0; row < frame.height; row++) {
        const yy = frame.top + row;
        if (yy < 0 || yy >= height) continue;
        for (let col = 0; col < frame.width; col++) {
          const xx = frame.left + col;
          if (xx < 0 || xx >= width) continue;
          const idx = frame.indices[row * frame.width + col];
          if (idx === frame.transparent) continue;
          const t = idx * 3;
          const i = (yy * width + xx) * 4;
          canvas[i] = frame.table[t];
          canvas[i + 1] = frame.table[t + 1];
          canvas[i + 2] = frame.table[t + 2];
          canvas[i + 3] = 255;
        }
      }
      out.push({
        rgba: new Uint8ClampedArray(canvas),
        width,
        height,
        delay: frame.delay,
      });
      if (frame.disposal === 2) {
        clearRect(frame.left, frame.top, frame.width, frame.height);
      } else if (frame.disposal === 3) {
        canvas.set(backup);
      }
    }
    return out;
  }

  async function decodeWithImageDecoder(buffer, screen) {
    if (typeof ImageDecoder !== 'function' || !screen) return null;
    let decoder;
    try {
      decoder = new ImageDecoder({ data: buffer, type: 'image/gif' });
      await decoder.tracks.ready;
    } catch {
      return null;
    }
    try {
      const track = decoder.tracks.selectedTrack;
      const count = track.frameCount || 1;
      const first = await decoder.decode({ frameIndex: 0 });
      const vf0 = first.image;
      const frameW = vf0.displayWidth || vf0.codedWidth || 0;
      const frameH = vf0.displayHeight || vf0.codedHeight || 0;
      // GIF frames are often dirty rectangles. If we take that size as the
      // canvas, the result is a slim strip at the top of the real image.
      if (frameW !== screen.width || frameH !== screen.height) {
        vf0.close();
        return null;
      }
      const canvas = document.createElement('canvas');
      canvas.width = screen.width;
      canvas.height = screen.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const frames = [];
      for (let i = 0; i < count; i++) {
        const result = i === 0 ? first : await decoder.decode({ frameIndex: i });
        ctx.clearRect(0, 0, screen.width, screen.height);
        ctx.drawImage(result.image, 0, 0, screen.width, screen.height);
        const delay = Math.max(
          20,
          Math.round((result.image.duration || 100000) / 1000)
        );
        result.image.close();
        frames.push({
          rgba: copyRgba(ctx.getImageData(0, 0, screen.width, screen.height).data),
          width: screen.width,
          height: screen.height,
          delay,
        });
        if (i % 6 === 5) await yieldUi();
      }
      return frames;
    } finally {
      try {
        decoder.close();
      } catch {
        /* ignore */
      }
    }
  }

  async function decodeGif(buffer) {
    const screen = readScreenSize(buffer);
    const native = await decodeWithImageDecoder(buffer, screen);
    if (native && native.length) return native;
    const parsed = parseGif(buffer);
    const frames = compositeFrames(parsed);
    if (screen && frames[0]) {
      frames.forEach((frame) => {
        frame.width = screen.width;
        frame.height = screen.height;
      });
    }
    return frames;
  }

  function scaleFrame(frame, width, height) {
    if (frame.width === width && frame.height === height) {
      return copyRgba(frame.rgba);
    }
    const src = document.createElement('canvas');
    src.width = frame.width;
    src.height = frame.height;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    putRgba(sctx, frame.rgba, frame.width, frame.height);
    const dest = document.createElement('canvas');
    dest.width = width;
    dest.height = height;
    const dctx = dest.getContext('2d', { willReadFrequently: true });
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = 'medium';
    dctx.drawImage(src, 0, 0, width, height);
    return copyRgba(dctx.getImageData(0, 0, width, height).data);
  }

  function quantize(rgba, maxColors) {
    const buckets = new Map();
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3];
      const key =
        a < 16
          ? -1
          : ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
      const cur = buckets.get(key);
      if (cur) {
        cur.n++;
        cur.r += rgba[i];
        cur.g += rgba[i + 1];
        cur.b += rgba[i + 2];
      } else {
        buckets.set(key, {
          n: 1,
          r: rgba[i],
          g: rgba[i + 1],
          b: rgba[i + 2],
          t: a < 16,
        });
      }
    }
    const list = Array.from(buckets.values()).sort((a, b) => b.n - a.n);
    const palette = [];
    let transparent = -1;
    for (let i = 0; i < list.length && palette.length < maxColors; i++) {
      const b = list[i];
      if (b.t && transparent < 0) {
        transparent = palette.length;
        palette.push([0, 0, 0]);
        continue;
      }
      if (b.t) continue;
      palette.push([
        Math.round(b.r / b.n),
        Math.round(b.g / b.n),
        Math.round(b.b / b.n),
      ]);
    }
    if (!palette.length) palette.push([0, 0, 0]);
    while (palette.length < 2) palette.push([0, 0, 0]);
    return { palette, transparent };
  }

  function nearestIndex(palette, r, g, b) {
    let best = 0;
    let dist = 1e12;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const d =
        (p[0] - r) * (p[0] - r) +
        (p[1] - g) * (p[1] - g) +
        (p[2] - b) * (p[2] - b);
      if (d < dist) {
        dist = d;
        best = i;
      }
    }
    return best;
  }

  function applyPalette(rgba, palette, transparent) {
    const index = new Uint8Array(rgba.length / 4);
    const cache = new Map();
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      if (rgba[i + 3] < 16 && transparent >= 0) {
        index[p] = transparent;
        continue;
      }
      const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
      let idx = cache.get(key);
      if (idx == null) {
        idx = nearestIndex(palette, rgba[i], rgba[i + 1], rgba[i + 2]);
        cache.set(key, idx);
      }
      index[p] = idx;
    }
    return index;
  }

  function lzwEncode(minCodeSize, index) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = eoi + 1;
    const chunks = [];
    const block = [];
    let cur = 0;
    let shift = 0;

    function outputByte(value) {
      block.push(value & 255);
      if (block.length === 255) {
        chunks.push(Uint8Array.from(block));
        block.length = 0;
      }
    }

    function emit(code) {
      cur |= code << shift;
      shift += codeSize;
      while (shift >= 8) {
        outputByte(cur);
        cur >>= 8;
        shift -= 8;
      }
    }

    const table = Object.create(null);
    function reset() {
      for (const key in table) delete table[key];
      codeSize = minCodeSize + 1;
      nextCode = eoi + 1;
    }

    emit(clear);
    let prefix = index[0] & 255;
    for (let i = 1; i < index.length; i++) {
      const k = index[i] & 255;
      const key = (prefix << 8) | k;
      if (key in table) {
        prefix = table[key];
        continue;
      }
      emit(prefix);
      if (nextCode === 4096) {
        emit(clear);
        reset();
      } else {
        if (nextCode >= 1 << codeSize && codeSize < 12) codeSize++;
        table[key] = nextCode++;
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    if (shift > 0) outputByte(cur);
    if (block.length) chunks.push(Uint8Array.from(block));
    return chunks;
  }

  function colorBits(n) {
    let bits = 1;
    while (1 << bits < n) bits++;
    return Math.max(1, bits);
  }

  function writeGif(frames, width, height) {
    const out = [];
    function u8(v) {
      out.push(v & 255);
    }
    function u16(v) {
      out.push(v & 255, (v >> 8) & 255);
    }
    function bytes(arr) {
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
    }
    function str(s) {
      for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    }

    const first = frames[0];
    const gBits = colorBits(first.palette.length);
    const gSize = 1 << gBits;

    str('GIF89a');
    u16(width);
    u16(height);
    u8(0x80 | ((gBits - 1) << 4) | (gBits - 1));
    u8(0);
    u8(0);
    for (let i = 0; i < gSize; i++) {
      const c = first.palette[i] || [0, 0, 0];
      u8(c[0]);
      u8(c[1]);
      u8(c[2]);
    }

    str('\x21\xff\x0bNETSCAPE2.0\x03\x01');
    u16(0);
    u8(0);

    for (let f = 0; f < frames.length; f++) {
      const frame = frames[f];
      const bits = colorBits(frame.palette.length);
      const size = 1 << bits;
      const delayCs = Math.max(2, Math.round(frame.delay / 10));
      const trans = frame.transparent >= 0 ? 1 : 0;
      u8(0x21);
      u8(0xf9);
      u8(0x04);
      u8((1 << 2) | trans);
      u16(delayCs);
      u8(trans ? frame.transparent : 0);
      u8(0);

      u8(0x2c);
      u16(0);
      u16(0);
      u16(width);
      u16(height);
      u8(0x80 | (bits - 1));
      for (let i = 0; i < size; i++) {
        const c = frame.palette[i] || [0, 0, 0];
        u8(c[0]);
        u8(c[1]);
        u8(c[2]);
      }
      const minCode = Math.max(2, bits);
      u8(minCode);
      const blocks = lzwEncode(minCode, frame.index);
      for (let i = 0; i < blocks.length; i++) {
        u8(blocks[i].length);
        bytes(blocks[i]);
      }
      u8(0);
    }
    u8(0x3b);
    return new Uint8Array(out);
  }

  function pickFrames(frames, skip, minDelay) {
    const picked = [];
    for (let i = 0; i < frames.length; i += skip) {
      const slice = frames.slice(i, i + skip);
      let delay = 0;
      for (let j = 0; j < slice.length; j++) delay += slice[j].delay;
      picked.push({
        ...slice[0],
        delay: Math.max(minDelay, delay),
      });
    }
    return picked.length ? picked : frames.slice(0, 1);
  }

  async function encodeStrategy(frames, strategy, onProgress) {
    const srcW = frames[0].width;
    const srcH = frames[0].height;
    const scale = Math.min(1, strategy.maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));
    const picked = pickFrames(frames, strategy.skip, strategy.minDelay);
    const encoded = [];
    const expected = width * height;
    for (let i = 0; i < picked.length; i++) {
      const rgba = scaleFrame(picked[i], width, height);
      if (rgba.length !== expected * 4) {
        throw new Error('GIF frame scale produced the wrong size.');
      }
      const { palette, transparent } = quantize(rgba, strategy.colors);
      const index = applyPalette(rgba, palette, transparent);
      if (index.length !== expected) {
        throw new Error('GIF frame index length does not match the image.');
      }
      encoded.push({
        palette,
        transparent,
        index,
        delay: picked[i].delay,
      });
      if (onProgress) {
        onProgress((i + 1) / picked.length, 'Shrinking frames…');
      }
      if (i % 3 === 2) await yieldUi();
    }
    const bytes = writeGif(encoded, width, height);
    const screen = readScreenSize(bytes);
    if (!screen || screen.width !== width || screen.height !== height) {
      throw new Error('Encoded GIF has the wrong size.');
    }
    return bytes;
  }

  function seekVideo(video, time) {
    return new Promise((resolve, reject) => {
      const duration = video.duration || 0;
      const target = Math.min(
        Math.max(0, time),
        Math.max(0, duration > 0 ? duration - 0.04 : 0)
      );
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', finish);
        video.removeEventListener('error', fail);
        resolve();
      };
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', finish);
        video.removeEventListener('error', fail);
        reject(new Error('Could not read a frame from that clip.'));
      };
      const timer = setTimeout(finish, 900);
      video.addEventListener('seeked', finish);
      video.addEventListener('error', fail);
      try {
        video.currentTime = target;
      } catch (error) {
        fail();
      }
    }).then(() => yieldUi());
  }

  function loadVideo(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = url;
      const fail = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read that clip. Try a short MP4.'));
      };
      video.addEventListener('error', fail);
      video.addEventListener('loadedmetadata', async () => {
        try {
          await video.play().catch(() => {});
          video.pause();
          resolve({ video, url });
        } catch (error) {
          URL.revokeObjectURL(url);
          reject(error);
        }
      });
    });
  }

  async function framesFromVideo(file, onProgress) {
    const { video, url } = await loadVideo(file);
    try {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const duration = video.duration || 0;
      if (!width || !height || !duration) {
        throw new Error('That clip has no video frames.');
      }
      const clip = Math.min(duration, MAX_CLIP_SEC);
      const count = Math.max(1, Math.round(clip * CLIP_FPS));
      const delay = Math.round(1000 / CLIP_FPS);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const frames = [];
      for (let i = 0; i < count; i++) {
        await seekVideo(video, (i + 0.01) / CLIP_FPS);
        ctx.drawImage(video, 0, 0, width, height);
        frames.push({
          rgba: copyRgba(ctx.getImageData(0, 0, width, height).data),
          width,
          height,
          delay,
        });
        if (onProgress) {
          onProgress((i + 1) / count, 'Turning the clip into a GIF…');
        }
        if (i % 2 === 1) await yieldUi();
      }
      return { frames, trimmed: duration > MAX_CLIP_SEC };
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  async function encodeFramesToLimit(frames, hardMax, onProgress, fromVideo) {
    const strategies = fromVideo
      ? buildVideoStrategies(frames[0].width, frames[0].height)
      : buildStrategies(frames[0].width, frames[0].height);
    let best = null;
    for (let s = 0; s < strategies.length; s++) {
      const bytes = await encodeStrategy(frames, strategies[s], (p, note) => {
        if (onProgress) onProgress((s + p) / strategies.length, note);
      });
      if (!best || bytes.length < best.length) best = bytes;
      if (bytes.length <= hardMax) return bytes;
    }
    return best;
  }

  async function compressGifFile(file, options) {
    const opts = options || {};
    const hardMax = opts.maxBytes || HARD_MAX;
    const onProgress = opts.onProgress || function () {};

    if (!file) throw new Error('Choose a GIF or a short MP4.');
    const video = isVideoFile(file);
    const inputMax = video ? VIDEO_INPUT_MAX : INPUT_MAX;
    if (file.size > inputMax) {
      throw new Error(
        video
          ? 'That clip is too large to convert here (32 MB max).'
          : 'That GIF is too large to shrink here (16 MB max).'
      );
    }

    if (!video && file.size <= hardMax) {
      onProgress(1, 'Ready — ' + formatBytes(file.size));
      return {
        file,
        originalBytes: file.size,
        bytes: file.size,
        changed: false,
        note: 'Ready — ' + formatBytes(file.size) + ' (under the 2 MB limit)',
      };
    }

    let frames;
    let trimmed = false;
    if (video) {
      onProgress(0.02, 'Reading clip…');
      const extracted = await framesFromVideo(file, (p, note) => {
        onProgress(p * 0.55, note);
      });
      frames = extracted.frames;
      trimmed = extracted.trimmed;
    } else {
      onProgress(0.02, 'Reading GIF…');
      frames = await decodeGif(await file.arrayBuffer());
    }

    const bytes = await encodeFramesToLimit(
      frames,
      hardMax,
      (p, note) => {
        onProgress(video ? 0.55 + p * 0.45 : p, note);
      },
      video
    );
    if (!bytes || bytes.length > hardMax) {
      throw new Error(
        video
          ? 'That clip is still over 2 MB as a GIF. Try a shorter MP4.'
          : 'Still over 2 MB after shrinking. Try a shorter or smaller GIF.'
      );
    }
    const out = new File([bytes], gifNameFrom(file), { type: 'image/gif' });
    const note = video
      ? 'Clip → GIF ' +
        formatBytes(file.size) +
        ' → ' +
        formatBytes(out.size) +
        (trimmed ? ' (first ' + MAX_CLIP_SEC + 's)' : '')
      : formatBytes(file.size) + ' → ' + formatBytes(out.size);
    onProgress(1, note);
    return {
      file: out,
      originalBytes: file.size,
      bytes: out.size,
      changed: true,
      note,
    };
  }

  global.compressGifFile = compressGifFile;
  global.formatGifBytes = formatBytes;
})(window);
