// Dev: the page from Vite (hot reload), the window from Electron.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import electron from 'electron';

const server = await createServer({ server: { port: 5175, strictPort: true } });
await server.listen();
const url = `http://localhost:${server.config.server.port}/`;
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, HB_DEV_URL: url } });
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
