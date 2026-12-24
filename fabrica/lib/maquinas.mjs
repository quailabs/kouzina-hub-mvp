// Máquinas para las que se puede sacar un ejecutable.
//   node: carpeta y archivo de Node.js oficial en nodejs.org/dist/v<versión>/
//   formato: sea → un solo archivo con todo dentro · app → aplicación de Mac (.app)
export const MACHINES = {
  windows:{ nombre:'Windows', detalle:'Windows 10 u 11 de 64 bits', formato:'sea', sistema:'win32', node:'win-x64', extension:'.exe' },
  'mac-apple':{ nombre:'Mac con chip Apple', detalle:'M1 o posterior', formato:'app', sistema:'darwin', node:'darwin-arm64' },
  'mac-intel':{ nombre:'Mac con Intel', detalle:'macOS 11 o posterior', formato:'app', sistema:'darwin', node:'darwin-x64' },
  linux:{ nombre:'Linux', detalle:'Ubuntu 20.04, Debian 10 o posterior, 64 bits', formato:'sea', sistema:'linux', node:'linux-x64' },
  'linux-arm':{ nombre:'Linux ARM', detalle:'Raspberry Pi 4 o 5 de 64 bits', formato:'sea', sistema:'linux', node:'linux-arm64' },
};
// Máquina en la que se está ejecutando la fábrica.
export const thisMachine = () => ({ 'win32-x64':'windows', 'darwin-arm64':'mac-apple', 'darwin-x64':'mac-intel', 'linux-x64':'linux', 'linux-arm64':'linux-arm' })[`${process.platform}-${process.arch}`] || null;
