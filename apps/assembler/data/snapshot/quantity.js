// Upstream slot renderer label pass (source line 33709).
const gq = Math.PI * 2;
function d(t, n) {
  if (n !== undefined) {
    t.translate(50, 50);
    t.Ts(n);
    t.rotate((1 - n) * gq * -1.5);
    t.translate(-50, -50);
  }
}
function nR(t) {
  if (t >= 1000000000000) {
    return Math.floor(t / 1000000000000 * 100) / 100 + "t";
  } else if (t >= 1000000000) {
    return Math.floor(t / 1000000000 * 100) / 100 + "b";
  } else if (t >= 1000000) {
    return Math.floor(t / 1000000 * 100) / 100 + "m";
  } else if (t >= 1000) {
    return Math.floor(t / 1000 * 100) / 100 + "k";
  } else {
    return Math.floor(t);
  }
}
const gv = "\"Fredoka One\"";
function drawQuantity(a, slot) {
  a.Ts ??= function (s) {
    this.scale(s, s);
  };
  const i = {
      scrollTop: 0
    },
    m = [[slot, undefined]];
  for (const [t, n] of m) {
    a.save();
    a.translate(t.offsetLeft, t.offsetTop - i.scrollTop);
    a.Ts(t.offsetWidth / 100);
    d(a, n);
    const e = "x" + nR(t.qh);
    a.translate(87, 18);
    a.textAlign = "center";
    a.textBaseline = "bottom";
    a.fillStyle = "#fff";
    a.strokeStyle = "#000";
    a.lineWidth = 4;
    a.font = "bolder 28px " + gv;
    a.miterLimit = 2;
    a.rotate(Math.PI / 6);
    a.strokeText(e, 0, 0);
    a.fillText(e, 0, 0);
    a.restore();
  }
}
export { drawQuantity };
