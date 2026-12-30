// Avvia Electron togliendo ELECTRON_RUN_AS_NODE: nei terminali di VS Code è impostata e farebbe
// partire Electron come semplice Node, senza finestra.
const { spawn } = require('child_process');
const path = require('path');
const electron = require('electron'); // da Node restituisce il percorso dell'eseguibile

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env, cwd: path.join(__dirname, '..') });
child.on('close', (code) => process.exit(code ?? 0));
