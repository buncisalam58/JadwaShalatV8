// Menjalankan Worker tiruan di http://127.0.0.1:PORT untuk uji manual/E2E.  node --experimental-sqlite test/serve.mjs 8700
import { makeWorker, startServer } from './mock-runtime.mjs';
const w = await makeWorker();
await startServer(w, Number(process.argv[2] || 8700));
console.log('Worker tiruan siap di port', process.argv[2] || 8700, '(SETUP_KEY=kunci-setup-uji)');
