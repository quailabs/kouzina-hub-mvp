# Fábrica de ejecutables

Saca el programa de cada restaurante para Windows, Mac y Linux con su nombre, su icono, sus colores, su carta, sus mesas y sus datos de facturación ya puestos. Quien lo instala solo hace doble clic.

## Sacar el ejecutable de un cliente

Hace falta Node.js 20 o posterior. Desde la carpeta del proyecto:

```bash
node fabrica
```

Se abre un panel en el navegador, que solo funciona en este ordenador.

1. Pulsa **Nuevo cliente**, escribe el nombre del restaurante y elige su tipo de negocio. Hereda la carta, las mesas y los módulos de ese tipo.
2. Cambia lo que sea suyo: color, icono, logo del tique, datos fiscales, mesas y carta. Debajo de cada dato se ve de qué nivel sale.
3. Pulsa **Probar aquí** para ver su app con datos de mentira, sin instalar nada.
4. En **Sacar el ejecutable**, elige la máquina y descarga el zip. Lleva dentro un `LEEME.txt` con los pasos para instalarlo.

La primera vez descarga de nodejs.org el Node.js oficial de cada máquina y comprueba su huella. Se puede sacar cualquier máquina desde cualquier ordenador:

| Máquina | Sirve para | Qué sale |
|---|---|---|
| `windows` | Windows 10 u 11 de 64 bits | un `.exe` |
| `mac-apple` | Mac con chip M1 o posterior | una aplicación |
| `mac-intel` | Mac con Intel, macOS 11 o posterior | una aplicación |
| `linux` | Ubuntu 20.04, Debian 10 o posterior | un ejecutable |
| `linux-arm` | Raspberry Pi 4 o 5 de 64 bits | un ejecutable |

Lo mismo desde la terminal:

```bash
node fabrica nuevo "Bar La Plaza" --tipo bar          # da de alta un cliente
node fabrica ver los-portales                         # su perfil y de qué nivel sale cada dato
node fabrica validar                                  # revisa todos los clientes
node fabrica construir los-portales                   # todas sus máquinas
node fabrica construir los-portales --maquina windows
node fabrica construir todos                          # todos los clientes, tras una mejora común
node fabrica construir generico                       # el instalador sin cliente
```

Los zips quedan en `dist/<cliente>/`, y `dist/registro.jsonl` apunta qué se sacó, cuándo y con qué huella. La ventana del servidor del local muestra la misma compilación.

## Herencia

Cada nivel es un archivo que solo dice lo que cambia respecto al anterior:

| Nivel | Archivo | Para qué |
|---|---|---|
| Base | `base.json` | Lo común a todos. Un cambio aquí llega a todos en su siguiente ejecutable. |
| Tipo de negocio | `tipos/<tipo>.json` | Restaurante, bar, cafetería o para llevar. Un tipo puede heredar de otro. |
| Cliente | `clientes/<cliente>/cliente.json` | Lo propio de un restaurante. |
| Privado | `privado/<cliente>.json` | Sus datos fiscales y claves. No se sube a git. |

Por ejemplo, una cafetería hereda del bar, que hereda del restaurante, y su cliente puede ser tan corto como esto:

```json
{ "hereda": "cafeteria", "nombre": "Café Central", "marca": { "color": "#7a4a21" } }
```

- Los objetos se mezclan dato a dato. Las listas, como las mesas, se sustituyen enteras.
- `null` quita un dato heredado.
- El segundo local de un cliente hereda del primero con `"hereda": "cliente:los-portales"`. Se lleva la marca y los datos fiscales, pero tiene su propio identificador y su propia clave. Si factura con el mismo NIF, necesita otra serie, y la fábrica avisa si se te olvida.
- Todos los datos que admite un perfil están en `lib/campos.mjs`. Si escribes uno que no existe, la fábrica avisa y propone el más parecido.

### Carta

Es un archivo de texto que se puede pegar desde un correo o un PDF:

```
# ☕ Cafés
Café con leche | 1,50 | En taza o en vaso
+ Leche de avena | 0,40

# 🍽️ Comidas
Menú del día | 13,50 | Bebida incluida
* Primer plato: Sopa del día; Ensalada mixta; Torreznos +1,50
* Segundo plato: Cocido; Merluza a la plancha +1,50
```

`#` abre una categoría, `+` añade un extra al producto de arriba y `*` es un plato del menú, con sus opciones separadas por `;`.

### Módulos

`modulos.json` es el catálogo de partes de la app. Todas están encendidas salvo que un nivel las apague:

```json
{ "modulos": { "ia": false, "reservas": { "activo": true, "opciones": { "url": "https://xxxx.supabase.co", "key": "sb_publishable_…" } } } }
```

Para añadir un módulo nuevo, apúntalo en `modulos.json` y relaciona su pestaña en `MODULE_OF` (`public/app.js`). Un módulo apagado no se ve en la app, pero su código sigue dentro: ordena la pantalla, no es una licencia.

## Carta

La carta es un texto (`carta.txt`) que se escribe en el panel, en **Ver y cambiar la carta**, o con cualquier editor:

```text
# ☀️ Desayunos
Americano | 3,50 | Café, tostada de mantequilla y mermelada y zumo de naranja
! gluten, lácteos
+ Café con leche | 0,00
+ Pan sin gluten | 1,00
```

- `#` abre una categoría, con su icono si se quiere. Debajo, un producto por línea: nombre, precio con IVA y descripción.
- `!` dice los alérgenos del producto de arriba: gluten, crustáceos, huevo, pescado, cacahuetes, soja, lácteos, frutos secos, apio, mostaza, sésamo, sulfitos, altramuces y moluscos. `! ninguno` dice que se ha comprobado y no lleva. Sin esa línea, la app pone «por verificar».
- `+` añade un extra, y `*` un plato del menú con sus opciones separadas por `;`.

Los alérgenos tienen que salir del restaurante: la fábrica solo comprueba que estén bien escritos.

## Datos privados

El repositorio es público, así que la razón social, el NIF, la dirección y las claves no se admiten en `clientes/`. El panel los guarda solo en `privado/`, que git ignora. **Haz copia de esa carpeta**, porque no está en GitHub. Con la variable `KOUZINA_FABRICA_PRIVADO` se puede tener en otro sitio, por ejemplo en una carpeta sincronizada.

Si a un cliente le faltan esos datos, la fábrica avisa y el ejecutable sale igual: se completan en el ordenador del local.

`privado/comun.json` guarda lo común a todos: el NIF y la razón social del fabricante, y la clave maestra de la nube.

Nunca entran en un ejecutable el certificado digital ni las contraseñas. Cada restaurante elige su certificado en su propio ordenador.

## Nube

Con `nube.url` y la clave maestra (el secreto `KOUZINA_HUB_SECRET` del Worker) puestas en la base, cada ejecutable sale ya conectado. La clave maestra no viaja: con ella se calcula una clave distinta para cada local, que solo abre ese local.

La web tiene que estar desplegada con esta versión para aceptar esas claves: `npx wrangler deploy --env staging`. Los locales ya instalados con la clave maestra siguen funcionando.

En la primera conexión manda quien ya haya trabajado, el local o la nube, y los cobros y pedidos de los dos se juntan. Antes se guarda una copia de cada lado en `__alta.json`, en la carpeta de datos del local. Cada local tiene un solo servidor: no dejes el mismo ejecutable funcionando en dos ordenadores con la nube puesta, porque cada uno mandaría su copia.

## Qué pasa en el ordenador del local

- **Ordenador nuevo**: arranca con el nombre, la carta, las mesas y los datos fiscales del perfil. La facturación viene rellenada, pero sin activar.
- **Actualización**: se abre el archivo nuevo encima. Se conservan la carta, las mesas, los cobros y las facturas. Lo que el local haya cambiado gana al perfil, que solo pone el nombre, rellena lo que esté vacío y cambia por lo del cliente la carta, las mesas y el inventario de El Rincón si nadie los ha tocado.
- **Tenía la carta de muestra de su tipo y ahora sale con la suya**: los platos de muestra que nadie haya cambiado dejan su sitio a la carta del cliente. Se quedan los que el local añadió o cambió, y también los de las cuentas abiertas.
- **Venía del instalador genérico (`el-rincon`)**: si los datos son del mismo restaurante, por NIF o por nombre, los trae solos. Si no está claro, no mezcla nada y lo pregunta en la app. Los QR de las mesas y la tarjeta de fidelidad llevan el identificador en el enlace: los que se hicieron con `el-rincon` hay que volver a sacarlos.
- **Tenía el ejecutable de otro cliente**: cada uno conserva sus datos y su configuración, y el certificado no pasa de uno a otro.

## Desde GitHub

El flujo **Fábrica** construye en cada cambio todas las máquinas de Los Portales y del instalador genérico, y las instala de verdad en Windows, Mac y Linux: pone el genérico, lo actualiza al del cliente, tira el servidor para ver que se levanta solo y lo desinstala. Los zips quedan para descargar en cada ejecución (**Actions > Fábrica**, artefacto `ejecutables`).

También se puede lanzar a mano eligiendo cliente y máquina con **Run workflow**. GitHub solo enseña ese botón cuando el flujo está en la rama principal, `main`.

Como el repositorio es público, ahí solo van los datos públicos. Los ejecutables con datos fiscales se sacan en tu ordenador.

## Mantenimiento

- **Avisos al instalar**: los programas no llevan firma digital, así que Windows y macOS avisan la primera vez. El `LEEME.txt` explica cómo seguir. Para quitar el aviso de Windows hace falta un certificado de firma de código: con él, pon la orden en `firma.windows` dentro de `privado/comun.json`, por ejemplo `signtool sign /n "Mi empresa" /fd SHA256 {archivo}`.
- **Versión de Node.js**: es la misma para todos y está en `ejecutable.node`, en `base.json`. Cámbiala cuando salga una versión de seguridad y vuelve a sacar los ejecutables.
- **Pruebas**: `node test/fabrica.test.mjs` y `node test/perfil.test.mjs`. La instalación real se prueba con `fabrica/pruebas/instalacion.mjs`, que toca el ordenador en el que se ejecuta.
