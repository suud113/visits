/* كشف العدادات — قراءة صور صفحات الكشف في الخلفية حتى لا تعلق الشاشة */
importScripts("meter-reader.js");
let ready = null;
const load = () => ready || (ready = fetch("model-paper.json").then(r => r.json()).then(m => DigitReader.setNet(m, "paper")).catch(e => { ready = null; throw e; }));
onmessage = async e => {
  const {id, bmp, rot} = e.data;
  try {
    await load();
    const res = await DigitReader.scanList(bmp, {rot}, p => postMessage({id, prog: p}));
    bmp.close && bmp.close();
    postMessage({id, done: true, rot: res.rot, cands: res.cands});
  } catch(err){ postMessage({id, err: String((err && err.message) || err)}); }
};
