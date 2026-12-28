// PlayEngine GPU worker: owns the OffscreenCanvas and runs the executor.
// Started by playengine.js as a module worker.
import { Executor } from './pe_executor.js';

let exec = null;
const post = (m) => self.postMessage(m);
post({ type: 'loaded' }); // playengine.js sends the canvas only now (startWorker)

self.onmessage = async (e) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'init': {
        exec = new Executor(post);
        const info = await exec.init(m.opts);
        post({ type: 'ready', info });
        break;
      }
      case 'memory': exec?.attachMemory(m.memory); break;
      case 'resize': exec?.resize(m.width, m.height); break;
      case 'visibility': exec?.setHidden(m.hidden); break;
      case 'options': exec?.setOptions(m.options); break;
      case 'stop': exec?.stop(); post({ type: 'stopped' }); break;
      case 'exportPipelines': post({ type: 'pipelines', list: exec ? exec.cache.list() : [] }); break;
      default: break;
    }
  } catch (err) {
    post({ type: 'fatal', message: String(err && err.message || err) });
  }
};
