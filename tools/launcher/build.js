// Builds Hexhub.exe (the starter, see Hexhub.cs) into the app folder – or into the folder given as first argument.
// Uses csc.exe from the .NET Framework 4 that ships with every Windows 10/11 (also on GitHub's windows runners).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const APP = path.resolve(__dirname, '..', '..');
const out = path.join(path.resolve(process.argv[2] || APP), 'Hexhub.exe');
const csc = ['Framework64', 'Framework'].map((f) => path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
if (!csc) throw new Error('csc.exe (.NET Framework 4) not found');
const icon = path.join(APP, 'icon.ico');
if (!fs.existsSync(icon)) throw new Error('icon.ico missing – run "node tools/make-icon.js" once');

execFileSync(csc, ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', `/win32icon:${icon}`, '/r:System.Windows.Forms.dll',
  `/out:${out}`, path.join(__dirname, 'Hexhub.cs')], { stdio: 'inherit' });
console.log(`  built ${out}`);
