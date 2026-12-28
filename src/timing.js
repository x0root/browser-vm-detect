/**
 * Optional deep mode: time GPU draw + pixel readback against a CPU task in a
 * Web Worker. The result is the median of per-round ratios (gpuMs / cpuMs).
 *
 * This is noisy and driver-dependent. The measurement is always returned so
 * it can be logged, but it is only scored when weights.timing.enabled is true.
 */

export function median(values) {
  const nums = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/** Source of the inline worker. Exported so tests can at least syntax-check it. */
export function workerSource() {
  return `
self.onmessage = function (e) {
  var opts = e.data || {};
  var rounds = opts.rounds || 5;
  var cpuIterations = opts.cpuIterations || 200000;
  var draws = opts.draws || 40;
  var size = opts.size || 384;
  var ratios = [];
  var error = null;
  var glRenderer = null;

  for (var r = 0; r < rounds; r++) {
    var t0 = performance.now();
    var x = 1;
    for (var i = 0; i < cpuIterations; i++) { x = (x * 1664525 + 1013904223) >>> 0; }
    var cpuMs = performance.now() - t0;
    var gpuMs = null;
    try {
      var canvas = new OffscreenCanvas(size, size);
      var gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) {
        error = 'no-webgl-in-worker';
      } else {
        var vsSrc = 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }';
        var fsSrc = 'precision highp float; uniform float u; void main(){ float s = 0.0; for (int i = 0; i < 24; i++) { s += sin(gl_FragCoord.x * u + float(i)); } gl_FragColor = vec4(s * 0.01, gl_FragCoord.y / 1024.0, 0.0, 1.0); }';
        var compile = function (type, src) {
          var shader = gl.createShader(type);
          gl.shaderSource(shader, src);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader compile failed');
          return shader;
        };
        var vs = compile(gl.VERTEX_SHADER, vsSrc);
        var fs = compile(gl.FRAGMENT_SHADER, fsSrc);
        var prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed');
        gl.useProgram(prog);
        var buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        var loc = gl.getAttribLocation(prog, 'a');
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        var u = gl.getUniformLocation(prog, 'u');
        var pixels = new Uint8Array(size * size * 4);
        gl.viewport(0, 0, size, size);
        // Warm-up draw so first-frame compile cost is not measured.
        gl.uniform1f(u, 0.01);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        gl.finish();
        var g0 = performance.now();
        for (var d = 0; d < draws; d++) {
          gl.uniform1f(u, 0.01 + d * 0.001);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        gl.finish();
        gpuMs = performance.now() - g0;
        glRenderer = gl.getParameter(gl.RENDERER) || null;
      }
    } catch (err) {
      error = String(err);
    }
    if (gpuMs != null && cpuMs > 0) ratios.push(gpuMs / cpuMs);
  }
  self.postMessage({ ratios: ratios, rounds: rounds, gl: glRenderer, error: error });
};
`;
}

/**
 * Run the worker timing test. Returns { available, ratio, ratios, gl, error }.
 * Never throws; resolves with available:false when workers/OffscreenCanvas
 * are unavailable.
 */
export async function runTimingTest(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const { rounds = 5, cpuIterations = 200000, draws = 40, size = 384, timeoutMs = 10000 } = opts;
  const hasWorker = typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  if (!hasWorker) return { available: false, reason: 'worker-unavailable', ratio: null };

  let url;
  try {
    url = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
  } catch (e) {
    return { available: false, reason: 'blob-unavailable', error: String(e), ratio: null };
  }

  return new Promise((resolve) => {
    let worker;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {
        /* ignore */
      }
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
      resolve(result);
    };
    const timer = setTimeout(() => done({ available: false, reason: 'timeout', ratio: null }), timeoutMs);

    try {
      worker = new Worker(url);
    } catch (e) {
      return done({ available: false, reason: 'worker-construct-failed', error: String(e), ratio: null });
    }
    try {
      worker.onmessage = (e) => {
        try {
          const raw = e && typeof e === 'object' ? e.data : null;
          const d = raw && typeof raw === 'object' ? raw : {};
          const rawRatios = d.ratios;
          const ratios = Array.isArray(rawRatios)
            ? rawRatios.filter((v) => typeof v === 'number' && Number.isFinite(v))
            : [];
          done({
            available: ratios.length > 0,
            ratio: median(ratios),
            ratios,
            rounds: d.rounds ?? rounds,
            gl: d.gl ?? null,
            error: d.error ?? null
          });
        } catch (err) {
          done({ available: false, reason: 'worker-message-error', error: String(err), ratio: null });
        }
      };
      worker.onerror = (err) => {
        let message = 'worker error';
        try {
          message = (err && err.message) || message;
        } catch {
          /* keep the default message */
        }
        done({ available: false, reason: 'worker-error', error: String(message), ratio: null });
      };
      worker.postMessage({ rounds, cpuIterations, draws, size });
    } catch (e) {
      done({ available: false, reason: 'worker-failed', error: String(e), ratio: null });
    }
  });
}
