// Datos del local de demostración (El Rincón). Con ellos arranca un local que no
// trae los suyos; los clientes de la fábrica llevan su propia carta y sus mesas.
export const DEMO_MENU = [
  { id:'desayunos', name:'Desayunos', icon:'☀️', items:[
    { id:'tostada', name:'Tostada con tomate', description:'Pan tostado, tomate y aceite de oliva.', price:2.20, modifiers:[{id:'singluten',name:'Pan sin gluten',price:1.00},{id:'mantequilla',name:'Extra mantequilla',price:.40},{id:'jamon',name:'Jamón york extra',price:.90}] },
    { id:'desayuno-chico', name:'Mi desayuno', description:'Tostada, café y zumo.', price:4.50, modifiers:[] }
  ]},
  { id:'comidas', name:'Comidas', icon:'🍽️', items:[
    { id:'menu-dia', name:'Menú del día', description:'Elige un primero, un segundo y un postre. Bebida incluida.', price:13.50, kind:'package', courses:[{id:'primero',name:'Primer plato',required:true,options:[{id:'sopa',name:'Sopa del día',supplement:0,available:true},{id:'ensalada',name:'Ensalada mixta',supplement:0,available:true},{id:'torreznos',name:'Torreznos',supplement:1.5,available:true}]},{id:'segundo',name:'Segundo plato',required:true,options:[{id:'cocido',name:'Cocido completo',supplement:0,available:true},{id:'pollo',name:'Pollo asado',supplement:0,available:true},{id:'merluza',name:'Merluza a la plancha',supplement:1.5,available:true}]},{id:'postre',name:'Postre',required:true,options:[{id:'fruta',name:'Fruta de temporada',supplement:0,available:true},{id:'flan',name:'Flan casero',supplement:0,available:true},{id:'tarta',name:'Tarta de la casa',supplement:1,available:true}]}] },
    { id:'ensalada', name:'Ensalada de la casa', description:'Ensalada fresca con ingredientes de temporada.', price:7.00, modifiers:[{id:'sinqueso',name:'Sin queso',price:0},{id:'extrapollo',name:'Extra pollo',price:1.50}] }
  ]},
  { id:'bebidas', name:'Bebidas', icon:'🥤', items:[
    { id:'refresco', name:'Refresco', description:'Consulta las variedades disponibles.', price:2.00, modifiers:[{id:'hielo',name:'Con hielo',price:0},{id:'sinhielo2',name:'Sin hielo',price:0}] },
    { id:'cerveza', name:'Cerveza', description:'', price:2.30, modifiers:[] }
  ]},
  { id:'cafes', name:'Cafés', icon:'☕', items:[
    { id:'cafe', name:'Café', description:'Café recién hecho.', price:1.50, modifiers:[{id:'doble',name:'Doble',price:.60},{id:'leche-avena',name:'Leche de avena',price:.40}] }
  ]},
  { id:'postres', name:'Postres', icon:'🍰', items:[
    { id:'tarta', name:'Tarta de la casa', description:'Pregunta por el sabor del día.', price:3.50, modifiers:[] }
  ]}
];
export const DEMO_TABLES = [
  ...['B1','B2','B3','B4','B5','B6'].map((id,i)=>({id,area:'Sala',sort:i})),
  ...Array.from({length:10},(_,i)=>({id:`M${i+1}`,area:'Terraza',sort:i}))
];
export const DEMO_INVENTORY = [
  {id:'queso',name:'Queso curado',unit:'raciones',quantity:150,expiry:'2026-12-28',opened:'2026-12-26',postOpenDays:5,avgPerDay:40},
  {id:'jamon',name:'Jamón york',unit:'raciones',quantity:60,expiry:'2026-12-15',opened:'2026-12-10',postOpenDays:4,avgPerDay:18}
];
const DEMO = { menu:JSON.stringify(DEMO_MENU), tables:JSON.stringify(DEMO_TABLES), inventory:JSON.stringify(DEMO_INVENTORY) };
// ¿Sigue siendo lo de la demostración, sin que nadie lo haya tocado?
export const isDemo = (key, value) => JSON.stringify(value) === DEMO[key];
