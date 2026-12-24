// Instrucciones que acompañan a cada ejecutable, para quien lo instala en el local.
export function readme({ about, perfil }, machine) {
  const { nombre, archivo } = about, web = about.web ? ` (${about.web})` : '';
  const mac = machine.sistema === 'darwin', win = machine.sistema === 'win32';
  const install = win ? `1. Haz clic derecho en el zip > Extraer todo y abre «${archivo}.exe».
2. Si aparece «Windows protegió su PC», pulsa «Más información» y luego «Ejecutar de todas
   formas». Sale porque el programa todavía no lleva firma digital.
3. Acepta los permisos: abren el paso a las tablets y a los móviles del local.
4. Al terminar se abre la app. En el escritorio queda el icono «${archivo}».`
    : mac ? `1. Abre el zip y haz doble clic en «Instalar ${archivo}».
2. La primera vez macOS lo bloquea, porque el programa todavía no lleva firma de Apple.
   Cierra el aviso, entra en Ajustes del Sistema > Privacidad y seguridad, baja hasta el
   final y pulsa «Abrir igualmente».
3. Si pregunta si «${archivo}» puede buscar dispositivos en la red local o aceptar
   conexiones, pulsa Permitir: así llega a la impresora, a las tablets y a los móviles.
4. Al terminar se abre la app. En Aplicaciones queda el icono «${archivo}».`
      : `1. Descomprime el zip y abre «${archivo}»: clic derecho > Ejecutar como un programa.
   También vale desde la terminal:  ./"${archivo}"
2. Al terminar se abre la app. En el menú de aplicaciones queda el icono «${archivo}».
3. Si el ordenador tiene cortafuegos, abre el paso a las tablets y a los móviles:
   sudo ufw allow 9101/tcp`;
  const sleep = mac ? '\n- Evita que el Mac entre en reposo con el local abierto (Ajustes del Sistema > Energía o Batería).' : '';
  const remove = win ? `Configuración de Windows > Aplicaciones > ${perfil ? `${nombre} (Kouzina Local)` : 'Kouzina Local'} > Desinstalar.`
    : mac ? `En Terminal:  "$HOME/Library/Application Support/KouzinaLocal/bin/${archivo}" "$HOME/Library/Application Support/KouzinaLocal/v${about.version}-${about.build}/instalador.cjs" --desinstalar`
      : `./"${archivo}" --desinstalar`;
  const fiscal = perfil?.fiscal?.nif ? `los datos de ${nombre} ya vienen puestos; compruébalos en` : 'escribe la razón social, el NIF y la dirección en';
  const text = `${nombre} · Kouzina Local ${about.version} (compilación ${about.build})
${machine.nombre}: ${machine.detalle}

INSTALAR
${install}

PRIMEROS PASOS
- Impresora y cajón: Owner > Configuración > Hardware e impresoras.
- Facturación VeriFactu: ${fiscal}
  Owner > Configuración > Facturación, y actívala ahí. El certificado digital del
  restaurante se elige en este ordenador, en Hardware e impresoras > Conexión con la
  nube y AEAT.
- Móviles y tablets: con el mismo wifi, abre la dirección que sale al instalar
  (http://192.168.…:9101). Se pueden usar a la vez que el ordenador.${sleep}

ACTUALIZAR
Abre el archivo nuevo. Sustituye al anterior y conserva la carta, las mesas, los cobros
y las facturas.

QUITAR
${remove}
Los datos se quedan en la carpeta .kouzina-local de tu usuario. No la borres: la
normativa obliga a conservar el registro de facturación.

${about.fabricante ? `Hecho por ${about.fabricante}${web}. ` : ''}Incluye Node.js ${about.node}, con licencia MIT:
https://github.com/nodejs/node/blob/main/LICENSE
`;
  return Buffer.from(win ? `\ufeff${text.replace(/\n/g, '\r\n')}` : text);
}
