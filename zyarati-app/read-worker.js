/* زياراتي — قراءة صور واتساب في الخلفية (Web Worker) حتى لا تعلق الشاشة */
importScripts("reader.js");
let ready = null;
function load(){
  return ready || (ready = (async () => {
    VisitReader.setNet(await (await fetch("reader-model.json")).json(), "ar");
    try { VisitReader.setNet(await (await fetch("reader-model-en.json")).json(), "en"); } catch(e){}
  })().catch(e => { ready = null; throw e; }));
}
// smaller copy of the photo, kept with the stop for checking by eye
async function shrink(blob, max, q){
  let bmp; try { bmp = await createImageBitmap(blob, {imageOrientation: "from-image"}); } catch(e){ bmp = await createImageBitmap(blob); }
  const sc = Math.min(1, max / Math.max(bmp.width, bmp.height)), W = Math.round(bmp.width * sc), H = Math.round(bmp.height * sc);
  const cv = new OffscreenCanvas(W, H); cv.getContext("2d").drawImage(bmp, 0, 0, W, H); bmp.close && bmp.close();
  // sent back as bytes: a Blob made here can stop being readable once the worker is closed
  const buf = await (await cv.convertToBlob({type: "image/jpeg", quality: q})).arrayBuffer();
  return {buf, w: W, h: H};
}
onmessage = async e => {
  const {id, op, blob} = e.data;
  try {
    await load();
    if (op === "reset"){ VisitReader.resetScript(); postMessage({id, ok: true}); return; }
    const {g, W, H} = await VisitReader.grayFromBlob(blob);
    const r = VisitReader.readAuto(g, W, H);
    const ref = await shrink(blob, 1600, 0.8);
    postMessage({id, ok: true, r: {lats: r.lats, lngs: r.lngs, phones: r.phones, screen: r.screen, script: r.script}, ref}, [ref.buf]);
  } catch(err){ postMessage({id, ok: false, err: String((err && err.message) || err)}); }
};
