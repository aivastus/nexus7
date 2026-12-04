/**
 * ============================================================================
 * Nexus 7 — 16:9 Widescreen 2-Bit Nebula Wing Extensions (`52px` L + `52px` R)
 * ============================================================================
 *
 * Extends Andromeda's two 3-color (2-bit) Deluxe Paint stippled nebula backdrops
 * from 4:3 (`320×256`) to native PAL 16:9 LoRes (`424×256` = `52 + 320 + 52`):
 *   - `'part04'`  -> shared by Parts 4, 5, 6, and 7 (Golden Sphere, Gouraud Pulse,
 *                    Jagged Crack Shutter, and Volumetric Beams / Disco Ball).
 *   - `'part11b'` -> Part 11B (Celtic Swirl Phong Sphere).
 *
 * The center `320×256` pixels are ALWAYS copied verbatim from the original 1994
 * Amiga bitmaps at runtime — only the new `52px` left and `52px` right wings are
 * stored here as 2-bit-packed Amiga color indices (`1..3`), so every live Copper
 * palette fade, negative strobe, crack split, and bitplane remap works natively!
 */

const SRC_W = 320;
const SRC_H = 256;
const WING_W = 52;
const WIDE_W = 424;

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Uint8Array(128);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LUT[B64_CHARS.charCodeAt(i)] = i;
}

function decodeBase64(str) {
  const len = str.length;
  let pad = 0;
  if (len > 0 && str.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && str.charCodeAt(len - 2) === 61) pad++;
  const out = new Uint8Array(((len * 3) >>> 2) - pad);
  let oi = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LUT[str.charCodeAt(i) & 127];
    const c1 = B64_LUT[str.charCodeAt(i + 1) & 127];
    const c2 = B64_LUT[str.charCodeAt(i + 2) & 127];
    const c3 = B64_LUT[str.charCodeAt(i + 3) & 127];
    const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[oi++] = (v >>> 16) & 0xFF;
    if (oi < out.length) out[oi++] = (v >>> 8) & 0xFF;
    if (oi < out.length) out[oi++] = v & 0xFF;
  }
  return out;
}

const PART04_WINGS_B64 = (
  'qqqqqqqqqqqqqqqqqqqqqqrq////qur///+qqqqqqqqqqqqqqqqqqqqqqur///+r+v///6qqqqqqqqqqqqqqqqqqqqqq6v//' +
  '//r/////qqqqqqqqqqqqqqqqqqqqqqqq/v//6v////+qqqqqqqqqqqqqqqqqqqqqqqr+/7+q/////6qqqqqqqqqqqqqqqqqq' +
  'qqqqqv7/r6r+////qqqqqqqqqqqqqqqqqqqqqqqq/v+/qv////+qqqqqqqqqqqqqqqqqqqqqqqr6//+q/////6qqqqqqqqqq' +
  'qqqqqqqqqqqqqv7/////////qqqqqqqqqqqqqqqqqqqqqqqq/v////////+qqqqqqqqqqqqqqqqqqqqqqqr//////////6qq' +
  'qqqqqqqqqqqqqqqqqqqqqv//////////qqqqqqqqqqqqqqqqqqqqqqqq//////////+qqqqqqqqqqqqqqqqqqqqqqqr/////' +
  '///q/6qqqqqqqqqqqqqqqqqqqqqqqv7//////+r/qqqqqqqqqqqqqqqqqqqqqr7q//////+/qv+qqqqqqqqqqqqqqqqqqqqq' +
  'qvr//+///6+q/qqqqqqqqqqqqqqqqqqqqqqq/v//////q6r6qqqqqqqqqqqqqqqqqqqqqqr//////6+quqqqqqqqqqqqqqqq' +
  'qqqqqqqqqv//////qqr+qqqqqqqqqqqqqqqqqqqqqqqq//////+qqrqqqqqqqqqqqqqqqqqqqqqqqqr//////6qqqqqqqqqq' +
  'qqqqqqqqqqqqqqqvqv7/////v6qqqqqqqqqqqqqqqqqqqqqq6r+q/v////+/qqqqqqqqqqqqqqqqqqqqqqr6/6r+/////7+q' +
  'qqqqqqqqqqqqqqqqqqqqqvr/q///////r6qqqqqqqqqqqqqqqqqqqqqq/v+r//////+qqqqqqqqqqqqqqqqqqqqqqqr6/+r/' +
  '/////6qqqqqqqqqqqqqqqqqqqqqqqur/6v//////qqqqqqqqqqqqqqqqqqqqqqqqqr+q//////+vqqqqqqqqqqqqqqqq6qqq' +
  'qqqq6v//////+v+qqqqqqqqqqqqqqqqqqqqqvqr/67/6/7/+/6qq6qqqqqqqqqqqqqqqqqr/6v+qv/r/v/7/qqqqqqqqqqqq' +
  'qqqqqqqqqv/q/6r/+v+//v+qqqqqqqqqqqqqqqqqqrqq/+r/6v/////6/6qqqqqqqqqqqrqqqqqqqqq/6v/q//////q/qqqq' +
  'qqqqqqqqqqqqqqqqqv/6//////+qqq+qqqqqqqqqqqqqqqqqqqqq/////////6qqqqqqqqqqqqqqqqqqqqqqqqr/////////' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqv////////+rqqqqqqqqqqqqqqqqqqqqqqqq/////////6uqqqqqqqqqqqqqqqqqqqrqr6r/' +
  '////////q6qqqqqqqqqqqqqqqqqqqlq16v////////+qqqqqqqqqqqqqqqqqqqqqVtV6/////7+q/6qqqqqqqqqqqqqqqqqq' +
  'qqpW1Vr/////q6r+qqqqqqqqqqqqqqqqqqqqql6VWv/////rv/6qqqqqqqqqqqqqqqqqqqq+WrVX//////7//6uqqqqqqqqq' +
  'qqqqqqqqqtXq71X///+//v//r6qqqqqqqqqqqqqqqqpqVanqV7/q/7/+//+vqqqqqqqqqqqqqqqqqnpVqapXv+r/r/7//6+q' +
  'qqqqqqqqqqqqqqqqalWpele/6v+r/v//q6qqqqqqqqqqqqqqqqrqVa1eq//q/6v///+rqqqqqqqqqqqqqqqqqqpXtVep////' +
  'qv///6qqqqqqqqqqqqqqqqqqqnpVVa3/6r+q/v+/qqqqqqqqqqqqqqqqqqqqqlVVtb+vqqr+/6+qqqqqqqqqqqqqqqqqqqqq' +
  'VVVVr7+qqvr/q6qqqqqqqqqqqqqqqqqqqmpVVVWqv6qq6r+qqqqqqqqqr6qqqqqqqqqqWlVVVaqvqqqqqqqqqqqqqqq1qqqq' +
  'qqqqqqpXVVVVqqqqqqqq6qqqqqqqqtWqqqqqqqqqqlZVVVWqqqqqqqr+qqqqqqqq1aqqqqqqqqqqVlVVVaqqqqqqqv6rqqqq' +
  'qqrVqqqqqqqqqqpWVVVVqqqqqqqq6qqqqqqqqrWqqqqqqqqqqlp9VVWqqqqqqqqqqqqqqqqqquqqqqqqqqqqWulVVaqqqqqq' +
  'qqqqqqqqqqqqWquqqqqqqqpaqVVVqqqqqqqqqqqqqqqqqqpeqaqqqqqqql+r9VeqqqqqqqqqqqqqqqqqrV6rqqqqqqrqVfqr' +
  'VqqqqqqqqqqqqqqqqqrVeqqqqqqqqmpVWv1XqqqqqqqqqqqqqqqqqlWrqqqqqqqqalVaVVWqqqqqqqqqqqqqqqqqVamqqqqq' +
  'qqqqlV5VVaqqqqqqqqqqqqqqqqpVq6qqqqqqqqquV1VVqqqqqqqqqqqqqqqqqlWtqqqqqqqqqqpVVVWqqqqqqqqqqqqqqqqq' +
  'VaWqqqqq6qvq91VVVaqqqqqqqqqqqqqqqqpVtaqvqqpaqV5VVVVVqqqqqqqqqqqqqqqqqlVV65Wqq1qtVlVVVVWqqqqqqqqq' +
  'qqqqqqquVVVtlaqqWpVWVVVVraqqqqqqqqqqqqqqqqpVVVWVqqpaVVVVVVWtqqqqqqqqqqqqqqqqqlVVVb2qqnpVVVVVVe2q' +
  'qqqqqqqqqqqqqqqqVVVVq6q//lVVVdVXVaqqqqqqqqqqqqqqqqpeVVVVVVVVVVVVrV5VqqqqqqqqqqqqqqqqqmpVVVVVVVVV' +
  '1deqeq2qqqqqqqqqqqqqqqqqqn9VVVVVVVXVt3rlq6qqqqqqqqqqqqqqqqqqelVVVVVVVVW1VpWqqqqqqqqqqqqqqqqqqqrq' +
  'VVVVVVVVVbVWlaqqqqqqqqqqqqqqqqqqqqpXVVVVVVVVtVaVqqqqqqqqqqqqqqqq/qqqql5VVVVVVVWVXrWqqqqqqqqqqqqq' +
  'qqrXqqqqXlVVVVVVVdVapaqqqqqqqqqqqqqq6lWrqqpeVVVVVXtVVav+qqqqqqqqqqqqqqpqVa2q/ldVVVVV6tfVquqqqrqq' +
  'qqqqqqqqqmpVrapXVbVVVVWqqq+qqqq66q+qqqqqqqqqalXt6lVVrVZVVaqqqqqqqv7qtaqqqqqqqqqqV3vqVVWrV/VVq6qq' +
  'qqqq/qq+qqqqqqqqqqq6eqpXVatVrVatqqqqqqr6qqqqqqqqqqqqqqp6qlet6lWperWqqqqqqnqrqqqqqqqqqqqqqmqqXqt6' +
  '1arqlaqqqqqqXqmnqq6qqqqqqqqqaqqqql7Vqqq3uqqqqqpX/bWqvqqqqqqqqqrqqqqqXlWqqqq6qqqqqlVV1areqqqqqqqq' +
  'qqqqqqpeVaqqqr6qqqqqVVVVr96qqqqqqqrqq6qqqnrVqqqqqqqqr6pVVVX1laqqqqqqqnqlqqqqarWqqqqqqqqqqlVXVVXV' +
  'qqqqqqqqXrWqqqqqqqqqqqqqqqqqtV5VVdW/qqqq+qpWVaqqqqqqqqqqqqqqqqql/lVVVdWqqqp6q1dVqqqqqqqqqqqqqqqq' +
  'qqWqX1VVtaqqqlqpV1Wqqqqqqqqqqqqqqqqqtap6VVWlqqqqeqtXVaqqqqqqqqqqqqqqqqq1+u9VfaWqqqqqqlZVqqqqqqqq' +
  'qqqqqqqqqq1W9VV9paqq6quqV1Wqqqq6qqqqqqqqqqqqq1e1X1W1qqp6rapVVaqqqrqqqqqqqqqqqqqrVbVeVfXqqnq16lVV' +
  'qqqquqqqqqqqqqqqqqpVtV5VVV+rXtV6VVWqqqqqqqqqqqqqqqqqqle1XlVVVf1XlV5VVaqqqqqqqqqqqqqqqqqqVq1eVVVV' +
  'VVXVXtVXqqqqqqqqqqqqqqqqqqr+q15VVVVVVdVXvV6qqqqqqqqqqqqqqqqqqqqqXlVVVVXVV1Wreqqqqqqqqqqqqqqqqqqq' +
  'qqpXVVVVVa1e1arqqqqqqqquqqqqqqqqqqqqalXVelVVrerXqqqqqqqqqqeqqqqqqqqqqqpqVbXqVVWtql+qqqqqqqqqrqqq' +
  'qqqqqqqqqqpXtapXVfWq/qqqqqqqqqqqqqqqqqqqqqqqqle1qldVVauqqqqqqqqqqqqqqqqqqqqqqqqqXtXqVfVfq6qq6qqq' +
  'qqqqqqqqqqqqqqqqqqp6VX9VrfqqqqpqqqqqqqqqqqqqqqqqqqqqqupVVVWt+qqqquqqqqqqqqqqqqqqqqqqqqqqqldVVa1e' +
  'vfqqqqqqqqqqqqqqqqqqqqqqqqqq/lVVrVdVX7WqqqqqqqqqqqqqqqqqqqqqqqrqVVX9V1VV1aqqqqqqqqqqqqqqqqqqqqqq' +
  '6qpWVVVV9VeVqqqqqqqqqqqqqr6qqqqqqqp6q17Vf3+1X7Wqqqqqqqqqqqrq/6uqqqqqquqpXrXqfrV6taqqqqqqqqqqqvr/' +
  'q6qqqqqqqqtepape1V61qqqqqqqqqqqq+v+rqqqqqqqqql6tqldVX7Wqqqqqqqqqqur7/6uqqqqqqqqqV6WqV1Vftaqqqqqq' +
  'qqqq+v//q6qqqqqqqvpVlepXVXtVq6qqqqqqqqr67//rq6qqqqqqelXV+1dV61Wtqqqqqqqqqvrvr/6v/qqqqqp6VVWtXtWq' +
  'VaWqqqqqqqqq6v+v/r//qqqqqnrVf616tapVpaqqqqqqqqqq/7/+v/+qqqqqarXqr6q/qletqqqqqqqqqur///6//qqqqqrq' +
  'paqvqr/6X62qqqqqqqqq6v//66+6qqqqquqtqv7q1V71qqqqqqqqqv/r//+rr6qqqqqqqquqXutVX7Wqqqqqqqrq/////6u/' +
  'qqqqqqqqqqpe7dVX1aqqqqqqqvr/////6///qqqqqqqqqlf9/VfVqqqqqqqq+v/////q//+qqqqqqqqqVlX9V5Wqqqqqqqr6' +
  '/7//v+r//6qqqqqqqqpedVVVtaqqqqqqqur/r/6//v//qqqqqqqqqvqvX/2rqqqqqqqq6v+vqvr///+qqqqqqqqqqqp6taqq' +
  'qqqqqqqq/qqq/v///6qqqqqqqqqqrl61qqqqqqqqqqqqqqr/////qqqqqqqqqqq1XrWqqqqqqqqqqqqq6v////+qqqqqqqqq' +
  '6rV6taqqqqqqqqqq6qr6/////6qqqqqqqqqqr/qvqqqqqqqqqqqqqvr/////qqqqqqqqqqqqqqqqqqqqqqqqqqqq+v////+q' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqqq+v///6qqqqqqqqqqqqqqqqqqqqqqqqqqqqr6////qqqqqqqqqqqqqqqqqqqqqqqqqqqu' +
  '6v////+qqqqqqqqqqqqqqqqqqqqqqqqqqrr6/////6qqqqqqqqqqqqqqqqqqqqqqqqqqqv//////qqqqqqqqqqqqqqqqqqqq' +
  'qqqqqqqq//////+qqqqqqqqqqqqqqqqqqqqqqqqqqqr//////6qqqqqqqqqqqqqqqqqqqqqqqqqqqv7/////qqqqqqqqqqqq' +
  'qqqqqqqqqqqqqqqq//////+qqqqqqqqqqqqqqqqqqqqqqqqqqqr//////qqqqqqqqqqqqqqqqqqqqqqqqqqq6v////+qqqqq' +
  'qqqqqqqqqqqqqqqqqqqqqqr6////v6qqqqqqqqqqqqqqqqqqqqqqqqqqqv7///+vqqqqqqqqqqqqqqqqqqqqqqqqqqqq/v+v' +
  '/6+qqqqqqqqqqqqqqqqqqqqqqqqqqq7//+//r6qqqqqqqqqqqqqqqqqqqqqqqqqq////6v+vqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qur////q/6+qqqqqqqqqqqqqqqqqqqqqqqqq6v///+r/r6qqqqqqqqqqqqqqqqqqqqqqqqr6////7/+qqqqqqqqqqqqqqqqq' +
  'qqqrqqqqqv7///+vr6qqqqqqqqqqqqqqqqqqqquvqqqq+u////+rqqqqqqqqqqqqqqqqqqqqq6+qqqr6////v6qqqqqqqqqq' +
  'qqqqqqqqqqqvq6qqqvr///+vqqqqqqqqqqqqqqqqqqqqqv+qqqqq+v///6+qqqqqqqqqqqqqqqqqqqqq/6/qv6r6////r6qq' +
  'qqqqqqqqqqqqqqqqqqr/v/r/qv7///+/qqqqqvqqqqqqqqqqqqqqqv///v+r/////7+qqqqq/6uqqqqqqqqqqqqq///+////' +
  '////r6qqqq7/q6qqqqqqqqqqqqr///+v/v///7+qqqqq//+rqqqqqqqqqqqqqv///6v/////r6qqqqr//6uqqqqqqqqqqqqq' +
  '////7/////+vqqqqqv//q6qqqqqqqqqqqqr//////////7+qqqqq/6uqqqqqqqqqqqqqqv//////////v6qqqqr//6qqqqqq' +
  'qqqqqqqq////////////qqqqqv//qqqqqqqqqqqqqqr//////////6uqqqqq//+rqqqqqqqqqqqqqv/////6////r6qqqqr/' +
  '/6+qqqqqqqqqqqqq////v+r///+rqqqqqv//r6qqqqqqqqqqqqr///+v6v/v/6qqqqqq//+vqqqqqqqqqqqqqv///6uq/r6+' +
  'qqqqqqr//6uqqqqqqqqqqqqq////q6r+/6qqqqqqqv/7qqqqqr6qqqqqqqqv/v+6/r//qqqqqqqq//qqqqrq/6qqqqqqqqr6' +
  '///////+q6qqqqqq+qqqqur/qqqqqqqqqqr/6/////6vqqqqqqv+q6qq6v+rqqqqqqqqqv/v//+v/q+qqqqqq/6rqqrq/6uq' +
  'qqqqqqrq/+///6v6q6qqqqr//6+qqqr/qqqqqqqqqur/7///q6qqqqqqqv//r6qqr/6rqqqqqqqqqv/v//+rqqqqqqqq////' +
  'v+7//7+qqqqqqqqq/uv///6qqqqqqqr//////////6qqqqqqquqqqv+//quqqqqqqv//////////q6qqqqqq6quq+q/++6+q' +
  'qqqq//////////+rqqqqqqqqqqqqqvr+v6qqqqr//////////6+qqqqqqqqqqqqqqv6/qqqqqv//////////r6qqqqqqqqqq' +
  'qqqq/r+qqqqq//////////+vqqqqqqqqqqqqqqr6r6qqqqr//////////6+qqqqqqqqqqqqrqqqqqqqqqv///////////6uq' +
  'qqqqqqqqqqqqqqqqqqqq+v////////+/qqqqqqqqqqqqqqqqqqqqqqrq/+r//////6+qqqqqqqqqqqqqqqqqqqqqquq/qv7/' +
  '////r6qqqqqqqqqqqqqqqqqqqqqq6q+q/v////+rqqqqqqqqqqqqqqqqqqqqqqr6q6r+/////6qqqqqqqqqq6quqqqqqqqqq' +
  'quqrqv7/////q6qqqqqqqqrqq6qqqqqqqqqq6q+qqv7///+vqqqqqqqqqqqqqqqqqqqqqqrqv6qq6v///6+qqqqqqqqqqqqq' +
  'qqqqqqqqquqvqqrq////r6qqqv6qqqqqqqqqqqqqqqqqqqqqqqr///+/+q+q/qqqqqqqqqqqqqqqqqqrqqqqqv7////+v6r+' +
  'qqqqqqqqqqqqqqqqqqqqqqqq/v////+/qv6qqqqqqqqqqqqqqqqqqqqqqqr+/////7+q76qqqqqqqqqqqqqqqqqqqqqq6v//' +
  '////v6r+qqqqqqqqqqqqqqqqqqqqqqr6+///////qv6qqqqqqqqqqqqqqqqqqqqqqvr//////////6qqqqqqqqqqqqqqqqqq' +
  'qqqq+v//////////qqqqqqqqqqqqqqqqqqqqqqr++v////////+qqqqqqqqqqqqqqqqqqqqqqv76/////////6qqqqqqqqqq' +
  'qqqqqqqqqqqq+v//////////qqqqqqqqqqqqqqqqqqqqqqqq//////////+qqqqqqqqqqqqqqqqqqqqqqqr+/////////6qq' +
  'qqqqqqqqqqqqqqqqqqqqqv7+////////qqqqqqqqqqqqqqqqqqqqqqqq/v7///////+qqqqqqqqqqqqqqqqqqqqqqqr+////' +
  '///7/6qqqqqqqqqqqqqqqqqqqqqqqqqq+v////r/qqqqqqqqqqqqqqqqqqqqqqqqqqr+////+v+qqqqqqqqqqqqqqqqqqqqq' +
  'qqqqqv7////q/6qqqqqqqqqqqqqqqqqqqqqqqqqq/v///6q/qqqqqqqqqqqqqqqqqqqqqqqqqr7/////qv6qqqqqqqqqqqqq' +
  'qqqqqqqqqqqq/v///7+q/6qqqqqqqqqqqqqqqqqqqqqqqqr6////v6r/qqqqqqqqqqqqqqqqqqqqqqqqqur/////qv+qqqqq' +
  'qqqqqqqqqqqqqqqqqqqq6v//r/6r/qqqqqqqqqqqqqqqqqqqqqqqqqrq//+r/q+6qqqqqqqqqqqqqqqqqqqqqqqqqqr//6v+' +
  'v6qqqqqqqqqqqqqqqqqqqqqqqqqqqv//q/7/qqqqqqqqqqqqqqqqqqqqqqqqqqqq//////+qqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqr/////v6qqqqqqqqqqqqqqqqqqqqqqqqqqqv////+vqqqqqqqqqqqqqqqqqqqqqqqqqqrq///v//+rqqqqqqqqqqqqqqqq' +
  'qqqqqqqqqur//6/+/6+qqqqqqqqqqqqqqqqqqqqqqqqq6v//r/7/v6qqqqqqqqqqqqqqqqqqqqqqqqqq//+v/v+/qqqqqqqq' +
  'qqqqqqqqqqqqqqqqqqr+/6/+/7+qqqqqqqqqqqqqqqqqqqqqqqqqqv7/6v/+/6qqqqqqqqqqqqqqqqqqqqqqqqqq/q/qr///' +
  'qqqqqqqqqqqqqqqqqqqqqqqqqqr+q6rr//+qqqqqqqqqqqqqqqqqqqqqqqqqqqqqquv//6qqqqqqqqqqqqqqqqqqqqqqqqqq' +
  'qqqq6///qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqrv//8='
);

const PART11B_WINGS_B64 = (
  'VVVVVVVVVVVVVVVVVVVVVVVVVa1WuaqqqqpVVVVVVVVVVVVVVVVVVVVVVVVVqVapqqqqqlVVVVVVVVVVVVVVVlVVVVVVVVWl' +
  'VqWqqqqqVVVVVVVVVVVVVVVWVVVVVVVVVZVWv6qqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVVWqqqmqqlVVVVVVVVVVVVVVVVVV' +
  'VVVVVX1VVapqraqqVVVVVVVVVVVVVVVVVVVVVVVVrVVVqqqtqqpVVVVVVVVVVVVVVVVVVVVVVVWVVVWpqq+qqlVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVWpqqqqVVVVVVVVVVVVVVVVVVVVVVVVVVVVVaWqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVVX9uqqqqlVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVbmqqqqqVVVVVVVVVVVVVVVVVVVVVVVVVVVVqapqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVVWr' +
  'qlWpqlVVVVVVVVVVVVVVVVVVVVVVVVVVVauqVauqVVVVVVVVVVVVVVVVVVVVVVVVVVVVpar5qqpVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVaqmqqlVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVlaqqVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWVqqpVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVWqqlVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVauqVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVr6pVVVVV' +
  'VVVVVVVVVVVVVV1VVVVVVVVVXVWtqlVVVVVVVVVVVVVVVVVVlVVVVVVVVVVtVamqVVVVVVVVVVVVVVVVVVVpVVVVVVVVVWVV' +
  'qapVVVVVVVVVVVVVVVVVVaVVVVVVVVVVVdWrqlVVVVVVVVVVVVVVVVVVpVVVVVVVVVVV1aqqVVVVVVVVVVVVVVVVVVatVVVV' +
  'VVVVVVXVqqpVVVVVVVVVVVVVVVVVVm1VVVVVVVVVVVVaqVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWtVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVX6lVVVVVVVVVVVVVVVVVVV9VVVVVVVVVVdVaqVVVVVVVVVVVVVVVVVXVVlVVVVVVVVVV1VqpVVVVVVVV' +
  'VVVVVVVVVb9qVVdVVVVV9VXVqqlVVVVVVVVVVVVVVVVVq2pVWlVVVVW1VtWqmlVVVVVVVVVZVVVVVVWqWlVVVVVVVZVWValV' +
  'VVVVVVVVVWlVVVVVVWpVVVVVVVVVVVZVa1VVVVVVVVVVZVVVVVVVVlVVVVVVVVVVVVVbVVVVVVVVVVVVVVVVVVVWVbVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVpVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV1W9VVVVVVVVVVVVV1VVVVVVVVVVVVVVVVVW6' +
  'qvVXVVVVVVVVVVW1VVVVVVVVVVVVVVVVVWqqpVpVVVVVVVVVVbVVVVVVVVVVVVVVVVVV6mqlWlVVVVVVVVVVrVVVVVVVVVVV' +
  'VVVVVVWqapVWVVVVVVVV1f+rVVVVVVVVVVVVVVVVVapqVVVVVVVVVVW1qqpVVVVVVVVVVVVVVVVVqqpVVVVVVVVVVZWqalVV' +
  'VVVVVVVVVVVVVVWqqlpVVVVVVVVVVapqVVVVVVVVVVVVVVVVVaqqWlVVVVVVVVVVqlpVVVVVVVVVVVVVVVVVqqpaVVVVVVVV' +
  'VVWqVlVVVVVVVVVVVVVVVVWqqmpVVVVVVVVVVaVWVVVVVVVVVVVVVVVVVaqqalVVVVVVVVVVlVZVVVVVVVVVVVVVVVVVqqqq' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWqqqpWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVaqqqlpVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVqmqrWlVVVVVVVVX1VVVVVVVVVVVVVVVVVVWqaqtaVVVVVVVVVbVWVVVVVVVVVVVVVVVVVapqqlpVVVVVVVVVrVpVVVVV' +
  'VVVVVVVVVVVVqmmqVpVVVVVVVVWtalVVVVVVVVVVVVVVVVWqqWpVVVZVVVVVVa1qVVVVVVVVVVVVVVVVVaq/VlVVVVVVVVVV' +
  'qapVVVVVVVVVVVVVVVVVqqpWVVVVVVVVVVWVqlVVVVVVVVVVVVVVVVWqquppVVVVVVVVVVWpVVVVVVVVVVVVVVVVVaqqqmpV' +
  'VVVVVVVVVbVVVVVVVVVVVVVVVVVVqqqqalVVVVVVVVVVtVVVVVVVVVVVVVVVVVWqqqpqVVVVVVVVVVW1VVVVVVVVVVVVVVVV' +
  'VaqqalVVVVVVVVVV1atVVVVVVVVVVVVVVVVVqqpaVVVVVVVVVVXVVlVVVVVVVVVVVVVVVVWqqlpV1VtVVVVVVVVWVVVVVVVV' +
  'VVVVVVVVVaqqWlXVWlVVVVVVVZVVVVVVVVVVVVVVVVVVqqpWVZVqVVVVVVVVpVVVVVVVVVVVVVVVVVWqqlalVmVVVVVVVVWp' +
  'VVVVVVVVVVVVVVVVVaqqVq1aVVVVVVVVVZVVVVVVVVVVVVVVVVVVqqparVpVVVVVVVVVVVVVVVVVVVVVVVVVVVWqqlpVWlVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVaqqalVZVVVVVVVVWlVVVVVVVVVVVVVVVVVVqqpqVVVVVVVVVdWa/1VVVVVVVVVVVVVVVVWq' +
  'qqpVVVVVVVVV1ZaqVVVVVVVVVVVVVVVVVaqqqlVVVVVVVVWVVqpVVVVVVVVVVVVVVVVVqqqqVVVVVVVVVZVVqlVVVVVVVVVV' +
  'VVVVVVWqqqpVdVVVVVVVVVWpVVVVVVVVVVVVVVVVVaqqqqqVVlVVVVVVValVVVVVVVVVVVVVVVVVqqqqqlZVVVVVVVVVqVVV' +
  'VVVVVVVVVVVVVVWqqqqqVlVVVVVVVVWlVVVVVVVVVVVVVVVVVaqqqqpWVVVVVVVVVa1VVVVVVVVVVVVVVVVVqqqaqlZWVVVV' +
  'VVVVpVVVVVVVVVVVVVVVVVWqqlpV1lpVVVVVVVWlVVVVVVVVVVVVVVVVVaqqVlWVWlVVVVVVVZVVVVVVVVVVVVVVVVVVqqpV' +
  'VVVaVVVVVVVVpVVVVVVVVVVVVVVVVVWqqlVVVVVVVVVVVVWtVVVVVVVVVVVVVVVVVaqqtVZVVVVVVVVVX5VVVVVVVVVVVVVV' +
  'VVVVqqqqWlVVVVVVVVVqVVVVVVVVVVVVVVVVVVWqqqpqVVVVVVVVVWVVVVVVVVVVVVVVVVVVVaqqqqpVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVqqqqWlVVVVVVVVVVVVVVVVVVVVVVVVVVVVWqqqpZVVVVVVVVVVVVVVVVVVVVVVVVVVVVVaqqqmpVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVqqqqWlVVVVVVVVVVVVVVVVVVVVVVVVVVVVWqqqpWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVaqqqlZV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVqqqqVdVXVVVVVVVV1VVVVVVVVVVVVVVVVVWqqqpWVVpVVVVVVX29VVVVVVVVVVVVVVVV' +
  'Vaqqql5VWVVVVVVVaatVVVVVVVVVVVVVVVVVqqqqWlVVVVVVVVWrqlVVVVVVVVVVVVVVVVVqqapqVVVVVVVV1ZaqVVVVVVVV' +
  'VVVVVVVVVaqqqmpVVVVVVfVVlapVVVVVVVVVVVVVVVVVqqqqVlVVVVVV9VZVqlVVVVVVVVVVVVVVVVWqqqpWVVVVVVWVVVWq' +
  'VVVVVVVVVVVVVVVVVaqqqlZ1VVVVVVVVVatVVVVVVVVVVVVVVVVVqqqqVqVVVVVVVVVVqlVVVVVVVVVVVVVVVVWqqqpalVVV' +
  'VVVVVa2pVVVVVVVVVVVVVVVVVaqqlVZVVVVVVVXVr6pVVVVVVVVVVVVVVVVVqqqqVlVVVVVVVZWqqlVVVVVVVVVVVVVVVVWq' +
  'qmpVVVVVVVVVbZWmVVVVVVVVVVVVVVVVVaqqVlVVVVVVVVVZlapVVVVVVVVVVVVVVVVVqqpVVVVVVVVVVVVVqlVVVVVVVVVV' +
  'VVVVVVWqqlVVVVVVVVVVVVWqVVVVVVVVVVVVVVVVVaWqWlVVVVVVVVVVVapVVVVVVVVVVVVVVVVVlapqVVVVVVVVVVVVqVVV' +
  'VVVVVVVVVVVVVVWVqqpVVVVVVVVVX1WrVVVVVVVVVVVVVVVVVVWpqlVVVVVVVVVr1apVVVVVaVVVVVVVVVVV1aWqVVVVVVVV' +
  '1WpWqlVVVZVqVVVVVVVVVVVVpqpVVVVVVVWVqlapVVVVlWpVVVVVVVVVVVWvqlZVVVVVVZWqVqlVVVVVWlVVVVVVVVVV1Z9a' +
  'VVVVVVVVVar6qlVVVVVVVVVVVVVVVVX1WlZVVVVVVVVVqaqqVVVVVVVVVVVVVVVVVbZWVVVVVVVVVVWlqqpVVVVVVVVVVVVV' +
  'VVVVqlVVVVVVVVVVVbWqqlVVVVVVVVVVVVVVVVVWVVVVVVVVVVVVtaqqVVVVVVVVVVVVVVVVVVZVVVVVVVVVVVW1qqpVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVa2qqlVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVq6qqVVVVVVVVVVVVVVVVVVVVVVVVVVVV/dWr' +
  'qqpVVVVVVVVVVVVVVVVVVVVVVVVVVVWtVuqqqlVVVVVVVVVVVVVVVVVWVVVVVVVVVaWq6qqqVVVVVVVVVVVVVVVVVVZVVVVV' +
  'VVVfpaq1qqpVVVVVVVVVVVVVVVVVWlVVVVVV1Vql6r6qqlVVVVVVVVVVVVVVVVVqVVVVVVVVVqXqqqqqVVVVVVVVVVVVVVVV' +
  'VWlVVVVVVVVV1aqqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVVXVr6qqqlVVVVVVVVVVVVVVVVVVVVVVVVVVVZWrqqqqVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVv6qqqqpVVVVVVVVVVVVVVVVVVVVVVVVVVb+qqqqqqlVVVVVVVVVVVVVVVVVVVVVVVVXVq6qqqqqq' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVZWqqqqqqqpVVVVVVVWlVlVVVVVVVVVVVVVVlaqqqqqqqlVVVVVVVaVWVVVVVVVVVVVVVVW9' +
  'qqqqqqqqVVVVVVVVpVZVVVVVVVVVVVVV9WqqqqqqqqpVVVVVVVWlVVVVVVVVVVVVVVW1aqmqqqqqqlVVVVVVVVZVVVVVVVVV' +
  'VVVVVa2qqqqqqqqqVVVVVVVVVlVVVVVVVVVVVVVVqaqWqqqqqqpVVVVVVVVVVVVVVVVVVVVVVVVVqlWqqqqqqlVVVVVVVVVV' +
  'VVVVVVVVVVVVVVWp1aqqqqqqVVVVVVVVVVVVVVVVVVVVVVVVVaW/qqqqqqpVVVVVVVVVVVVVVVVVVVVVVVVVpaqqqqqqqlVV' +
  'VVVVVVVVVVVVVVVVVVVVVVWlqqqqqqqqVVVVVVVVVVVVVVVVVVVVVVVVVaWqqqqqqqpVVVVVVVVVVVVVVVVVVVVVdVVVraqq' +
  'qqqqqlVVVVVVVVVVVVVVVVVVVVWpVVWrqqqqqqqqVVVVVVVVVVVVVVVVVVVVVala1aqqqqqqqqpVVVVVVVVVVVVVVVVVVVVX' +
  'qVr7qqqqqqqqqlVVVVVVVVVVVVVVVVVVVVWlVamqqqqqqqqqVVVVVVVVVVVVVVVVVVZVVZVVqqqqqqqqqqpVVVVVVVVVVVVV' +
  'VVVVVVVVVZWqqqqqqqqqqlVVVVVVVVVVVVVVVVVVVW1VlaqqqqqqqqqqVVVVVVVVVVVVVVVVVVVVlVX1qqqqqqqqqqpVVVVV' +
  'VVVVVVVVVVVVVVWVVrWqqqqqqqqqqlVVVVVVVVVVVVVVVVVVVVVVr6qqqqqqqqqaVVVVVVVVVVVVVVVVVVZVW1Wqqqqqqqqq' +
  'qupVVVVVVVVVVVVVVVVVVtVrlaqqqqqqqqqqqlVVVVVVVVVVVVVVVVVa9VqVqqqqqqqqqqqqVVVVVVVVVVVVVVVVVVqlWpWq' +
  'qqqqqqqqqqpVVVVVVVVVVVVVVVVVaq1alaqqqqqqqqqqqlVVVVVVVVVVVVVVVVWqqmrVqqqqqqqqqqqqVVVVVVVVVVVVVVVV' +
  'Vaqqar6qqqqqqqqqqqpVVVVVVVVVVVVVVVVVqqqqqqqqqqqqqqqqqlVVVVVVVVVVVVVVVVWqqqqqqqqqqqqqqqqqVVVVVVVV' +
  'VVVVVVVVVauqqqqqqqqqqqqqqqpVVVVVVVVVVVVVVVVVqmqpqqqqqqqqqqqqqlVVVVVVVVVVVVVVVVWqaqqqqqqqqqqqqqqq' +
  'VVVVVVVVVVVVVVVVVapqqqqqqqqqqqqqqqpVVVVVVVVVVVVVVVVVqqqqqqqqqqqqqqqqqlVVVVVVVVVVVVVVVVWqqqqqqqqq' +
  'qqqqqqqqVVVVVVVVVVVVVVVVVaqqqqqqqqqqqqqqqqpVVVVVVVVVVVVVVVVVqqqqqqqqqqqqqqqqqlVVVVVVVVVVVVVVVVWq' +
  'qqqqqqqqqqqqqqqqVVVVVVVVVVVVVVVVVa2qqqqqqqqqqqqqqqtVVVVVVVVVVVVVVVVVraqqqqqqqqqqqqpVqlVVVVVVVVVV' +
  'VVVVVVWtqqqqqqqqqqqqqlWtVVVVVVVVVVVVVVVVVa6qqqqqqqqqqqqmVqlVVVVVVVVVVVVVVVVVqqqqqqqqqqqqaqVWVVVV' +
  'VVVVVVVVVVVVVVWqqqqqqqqqqqpatbpVVVVVVVVVVVVVVVVVVaqqqqqqqqqqqlaVqlpVVVVVVVVVVVVVVVVVqqqqqqqqqqqq' +
  'VpWqWlVVVVVVVVVVVVVVVVWqqqqqqqqqqqpVlapaVVVVVVVVVVVVVVVVVaqqqqqqqqqqqlVVqVVVVVVVVVVVVVVVVVVVqqqq' +
  'qqqqqqqqVlVVVVVVVVVVVVVVVVVVVVWqqqqqqqqqqqpWVVVVVVVVVVVVVVVVVVVVVaqqqqqqqqqqqlpVVVVVVVVVVVVVVVVV' +
  'VVVVqqqqqqqaq6qqalVVVVVVVVVVVVVVlVpVVVWqqqqqqlaqqmplVVtVVVVVVVVVVVWVVVVVVaqqqqqqlqqqWlVVWVVVVVVV' +
  'VVVVVZVVVVVVqqqqqqqaqqpWVVVVVVVVVVVVVVVValVVVVWqqqqqqqqqqlVVVdVWVVVVVVVVVVVVVVVVVaqqqqqqqqpVVVVV' +
  'VVZVVVVVVVVVVVVVVVVVqqqqqqqqqlVVVVVVVVVVVVVVVVVVVVVVVVWqqqqqqqpqVVVVVVVVVVVVVVVVVVVVVVVVVaqqqqqq' +
  'qmpVVVVVVVVVVVVVVVVVVVVVVVVVqqqqqqqqalVVVVVVVVVVVVVVVVVVVVVVVVWqqqqqqqpaVWtVVVVVVVVVVVVVVVVVVVVV' +
  'VbqqqqqqqlrValVVVVVVVVVVVVVVVVVVVVVVqqqqqqqqVtWqVVVVVVVVVVVVVVVVVVVVVVWqqmqrqqpWlWpVVVVVVVVVVVVV' +
  'VVVVVVVVVaqq6qqqqlaVVlVVVVVVVVVVVVVVVVVVVVVVqqqqqqqqVVVVVVVVVVVVVVVVVVVVVVVVVVWqqqqqlqpVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVaqqqlqValVVVVVVVVVVVVVVVVVVVVVVVVVVqqaqVlVaVVVVVVVVVVVVVVVVVVVVVVVVVVVq1apWVVVV' +
  'vVVVVVVVVVVVVVVVVVVVVVVVVVqVqlZVVVVpVVVVVVVVVVVVVVVVVVVqVVVVWvWq/lVVVVVVVVVVVVVVVVVVVVVVVWtVVVVa' +
  'r6qqVlVVVVVVVVVVVVVVVVVVVVVVVVVVVVqXaqVaVVVVVVVVVVVVVVVVVVVVVVVVVVVVVlVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVpVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVValXVW1VVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVWqVdVaVVVVVVVVVVVVVVVVVVVVVVVVVVVVVapWtVZVVVVVVVVVVVVVVVVVVVVVVVVVVVVVqlq1VlVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVWqWpVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVapWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVlVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVaVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVpVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVWlVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVflVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWpVVVVVVVV' +
  'VVVVVVVVVf1VVVVVVVVVVVVVValVVVVVVVVVVVVVW1VfqVVVVVVVVVVVVVVVVVVVVVVVVVVVVdVa1WqlVVVVVVVVVVVVVVVV' +
  'VVVVVVVVVVVVVVmVWqVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVZVWpVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWlVVVVVVVV' +
  'VVVVVVVVVVVVVVVVVVVVVVVVValVVVVVVVVVVVVVVVVVVVVVVVWVVVVVVVVVq1VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWr' +
  'VVVVVVVVVVVVVVVVVVVVVVVVVVXVb1VV1WpVVVVVVVVVVVVVVVVVVVVVVVVVVb2q1Vu1qlVVVVVVVVVVVVVVVVVVVVVVVVVV' +
  'qaq1aquqVVVVVVVVVVVVVVVVVVVVVVVVVVWqqrmqq6o='
);

const _cache = {};
const _wideCache = {};

/**
 * Resolves whether `(width, height)` is a widescreen target (`height === 256`,
 * wider than 4:3 `320`/`640`) and returns `{ loW, hires, padLo }`, or `null` for 4:3.
 * Uses `hintLoW` when provided so even 32:9 LoRes (`768`) vs 16:10 HIRES (`768`) is unambiguous!
 * @param {number} width
 * @param {number} height
 * @param {number} [hintLoW]
 */
export function resolveWideTarget(width, height, hintLoW) {
  if (height !== SRC_H || width === 320 || width === 640) return null;
  if (hintLoW && hintLoW > SRC_W) {
    if (width === (hintLoW << 1)) {
      return { loW: hintLoW, hires: true, padLo: (hintLoW - SRC_W) >>> 1 };
    }
    if (width === hintLoW) {
      return { loW: hintLoW, hires: false, padLo: (hintLoW - SRC_W) >>> 1 };
    }
  }
  if (width > 640 && (width & 15) === 0) {
    const loW = width >>> 1;
    return { loW: loW, hires: true, padLo: (loW - SRC_W) >>> 1 };
  }
  if (width > SRC_W && width < 640 && (width & 7) === 0) {
    return { loW: width, hires: false, padLo: (width - SRC_W) >>> 1 };
  }
  return null;
}

/**
 * Builds (and caches) a `424×256` 2-bit Amiga index bitmap combining the `52px`
 * AI-outpainted left/right wings with the verbatim `320×256` original center.
 * @param {Uint8Array} center320 - Original 1994 `320×256` Amiga index bitmap.
 * @param {'part04'|'part11b'} key - Wing dataset key.
 * @returns {Uint8Array} `424×256` Amiga palette-index array.
 */
export function getWideBg424(center320, key) {
  if (_cache[key]) return _cache[key];
  const packed = decodeBase64(key === 'part11b' ? PART11B_WINGS_B64 : PART04_WINGS_B64);
  const out = new Uint8Array(WIDE_W * SRC_H);
  let pi = 0;
  for (let y = 0; y < SRC_H; y++) {
    const dstRow = y * WIDE_W;
    // Left wing (52 pixels = 13 packed bytes)
    for (let x = 0; x < WING_W; x += 4) {
      const b = packed[pi++];
      out[dstRow + x] = b & 3;
      out[dstRow + x + 1] = (b >>> 2) & 3;
      out[dstRow + x + 2] = (b >>> 4) & 3;
      out[dstRow + x + 3] = (b >>> 6) & 3;
    }
    // Center 320 pixels: 100% verbatim original 1994 Amiga bitmap
    const srcRow = y * SRC_W;
    for (let x = 0; x < SRC_W; x++) {
      out[dstRow + WING_W + x] = center320[srcRow + x];
    }
    // Right wing (52 pixels = 13 packed bytes)
    const rBase = dstRow + WING_W + SRC_W;
    for (let x = 0; x < WING_W; x += 4) {
      const b = packed[pi++];
      out[rBase + x] = b & 3;
      out[rBase + x + 1] = (b >>> 2) & 3;
      out[rBase + x + 2] = (b >>> 4) & 3;
      out[rBase + x + 3] = (b >>> 6) & 3;
    }
  }
  _cache[key] = out;
  return out;
}

/**
 * Builds (and caches) a `loW × 256` 2-bit Amiga index bitmap for ANY widescreen width:
 *   - Center `320×256` is always verbatim original 1994 artwork.
 *   - Inner `52px` on each side uses the AI-outpainted wings.
 *   - Beyond `424px` (e.g. 19.5:9 iPhone `520px`, 21:9 `568px`), seamlessly ping-pong
 *     reflects ONLY the outer `52px` AI wing so there is zero seam and zero center repetition!
 * @param {Uint8Array} center320
 * @param {'part04'|'part11b'} key
 * @param {number} loW
 * @returns {Uint8Array}
 */
export function getWideBg(center320, key, loW) {
  const base424 = getWideBg424(center320, key);
  if (loW === WIDE_W) return base424;
  const ck = key + '_' + loW;
  if (_wideCache[ck]) return _wideCache[ck];

  const out = new Uint8Array(loW * SRC_H);
  const pad = (loW - SRC_W) >>> 1;
  for (let y = 0; y < SRC_H; y++) {
    const dstRow = y * loW;
    const baseRow = y * WIDE_W;
    const srcRow = y * SRC_W;
    for (let x = 0; x < pad; x++) {
      const bx = WING_W - (pad - x);
      if (bx >= 0) {
        out[dstRow + x] = base424[baseRow + bx];
      } else {
        const d = -bx;
        const p = d % 102;
        const mx = p < 51 ? p : (102 - p);
        out[dstRow + x] = base424[baseRow + mx];
      }
    }
    for (let x = 0; x < SRC_W; x++) {
      out[dstRow + pad + x] = center320[srcRow + x];
    }
    const rStart = pad + SRC_W;
    for (let x = rStart; x < loW; x++) {
      const bx = WING_W + SRC_W + (x - rStart);
      if (bx < WIDE_W) {
        out[dstRow + x] = base424[baseRow + bx];
      } else {
        const d = bx - (WIDE_W - 1);
        const p = d % 102;
        const mx = (WIDE_W - 1) - (p < 51 ? p : (102 - p));
        out[dstRow + x] = base424[baseRow + mx];
      }
    }
  }
  _wideCache[ck] = out;
  return out;
}
