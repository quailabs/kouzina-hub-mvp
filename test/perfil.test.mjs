// Kouzina Local con el perfil de un cliente (perfil.json, lo pone la fábrica): arranca con
// su nombre, su carta y sus datos fiscales, y respeta lo que ya había en el ordenador.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPerfil, seedOf, fillState, withTicketDefaults, withoutTicketDefaults, sameRestaurant, resolveConfig, importShop, previousShop } from '../bridge/perfil.mjs';
import { isDemo, DEMO_MENU, DEMO_TABLES, DEMO_INVENTORY } from '../src/demo.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-perfil-'));
const perfil = {
  formato:1, id:'los-portales', nombre:'Los Portales', nombreCorto:'Los Portales', local:'los-portales', tipo:'restaurante', marca:{ color:'#a3362a' },
  modulos:{ reservas:{ activo:true, opciones:{ url:'https://demo.supabase.co', key:'sb_publishable_x' } } },
  fiscal:{ nombreComercial:'Los Portales Restaurante', razonSocial:'Empresa de Prueba SL', nif:'B12345674', direccion:'Plaza Mayor 1', serie:'LP', iva:10, modalidad:'sin-remision', entorno:'pruebas' },
  mesas:[{ id:'M1', area:'Sala', sort:0 }, { id:'T1', area:'Terraza', sort:0 }], carta:[{ id:'cafes', name:'Cafés', icon:'☕', items:[{ id:'cafe', name:'Café', description:'', price:1.5, modifiers:[] }] }],
  ajustes:{ pagoInmediato:true, costeObjetivo:28 }, tique:{ pieCobro:'Vuelvan pronto', logo:{ width:8, height:1, data:'AA==' } }, nube:{ url:'https://kh.example', clave:'kl1_suya' }, fabricante:{ nif:'12345678Z', nombre:'Fabricante' },
};
const other = { ...perfil, id:'la-plaza', local:'la-plaza', nombre:'La Plaza', fiscal:{ nombreComercial:'La Plaza', nif:'A58818501' }, nube:{} };
const root = name => { const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive:true }); return dir; };
const shop = (dir, name, state) => { fs.mkdirSync(path.join(dir, name), { recursive:true }); fs.writeFileSync(path.join(dir, name, 'state.json'), JSON.stringify(state)); };
const sale = { paid:[{ id:'p1' }], orders:[], invoices:[] };

// 1) Sin perfil, el instalador genérico de siempre
{
  assert.equal(loadPerfil(root('vacio')), null);
  assert.equal(resolveConfig({ token:'t' }, null, root('vacio')).config.shop, 'el-rincon');
  assert.equal(resolveConfig({ local:{ shop:'mi-bar' } }, null, root('vacio')).config.shop, 'mi-bar'); assert.equal(seedOf(null), undefined);
  fs.writeFileSync(path.join(tmp, 'perfil.json'), JSON.stringify(perfil)); assert.equal(loadPerfil(tmp).nombre, 'Los Portales');
  fs.writeFileSync(path.join(tmp, 'mal.json'), '{}'); assert.throws(() => loadPerfil(tmp, path.join(tmp, 'mal.json')), /no es un perfil/);
}

// 2) Ordenador nuevo: el local es el del cliente, con su nube y su fabricante
{
  const { config, save, changed } = resolveConfig({ token:'t' }, perfil, root('nuevo'));
  assert.deepEqual([config.shop, config.cloudUrl, config.hubSecret, config.producer.nif, config.reservas.url], ['los-portales', 'https://kh.example', 'kl1_suya', '12345678Z', 'https://demo.supabase.co']);
  assert.deepEqual([changed.importFrom, save.local.cliente, save.local.shop, save.local.anterior], ['', 'los-portales', 'los-portales', undefined]);
  // La segunda vez ya no cambia nada, y lo que se ajuste en este ordenador gana al perfil
  const again = resolveConfig({ ...save, local:{ ...save.local, cloudUrl:'https://otra.example', producer:{ nif:'87654321X' } } }, perfil, root('nuevo'));
  assert.deepEqual([again.save, again.config.cloudUrl, again.config.producer.nif, again.config.producer.name], [null, 'https://otra.example', '87654321X', 'Fabricante']);
}

// 3) Trabajaba como «el-rincon» y es el mismo restaurante: se traen sus datos y su configuración
{
  const dir = root('mismo'), saved = { token:'t', local:{ shop:'el-rincon', cloudUrl:'https://kh.example', hubSecret:'s', aeat:{ pfxPath:'/c.pfx' } } };
  shop(dir, 'el-rincon', { ...sale, fiscal:{ tradeName:'LOS PORTALES Restaurante' } });
  const { config, changed, save } = resolveConfig(saved, perfil, dir);
  assert.deepEqual([changed.importFrom, config.shop, config.aeat.pfxPath, config.hubSecret], ['el-rincon', 'los-portales', '/c.pfx', 's']);
  fs.writeFileSync(path.join(dir, 'el-rincon', 'vfChain.json'), '1'); fs.writeFileSync(path.join(dir, 'el-rincon', '__adopted.json'), 'true');
  importShop(dir, changed.importFrom, config.shop);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'los-portales')).sort(), ['state.json', 'vfChain.json']); assert.ok(fs.existsSync(path.join(dir, 'el-rincon', 'state.json')), 'los originales se quedan');
  // Con datos propios en «los-portales» no se pisa nada
  shop(dir, 'los-portales', sale); assert.equal(resolveConfig(saved, perfil, dir).changed.importFrom, '');
  assert.equal(resolveConfig({ local:{ shop:'los-portales', hubSecret:'s' } }, perfil, dir).changed.importFrom, ''); assert.equal(save.clientes.generico.shop, 'el-rincon');
}

// 4) No se sabe si es el mismo: no se mezcla nada, se ofrece en la app y el certificado no pasa
{
  const dir = root('dudoso'); shop(dir, 'el-rincon', { ...sale, menu:[{ items:[1, 2] }], tables:[1] });
  const { config, changed } = resolveConfig({ local:{ shop:'el-rincon', aeat:{ pfxPath:'/c.pfx' }, cloudUrl:'https://kh.example' } }, perfil, dir);
  assert.deepEqual([changed.importFrom, config.anterior, config.aeat, config.cloudUrl], ['', 'el-rincon', undefined, 'https://kh.example']);
  assert.deepEqual(previousShop(dir, 'el-rincon', isDemo), { shop:'el-rincon', productos:2, mesas:1, cobros:1, facturas:0 }); assert.equal(previousShop(dir, 'nada', isDemo), null);
  const offered = extra => { shop(dir, 'demo', { menu:DEMO_MENU, tables:DEMO_TABLES, orders:[], paid:[], invoices:[], ...extra }); return Boolean(previousShop(dir, 'demo', isDemo)); };
  assert.deepEqual([offered({}), offered(sale), offered({ menu:DEMO_MENU.slice(1) }), offered({ fiscal:{ nif:'A58818501' } })], [false, true, true, true], 'la demostración sin estrenar no se ofrece');
}

// 5) El ejecutable de otro cliente en el mismo ordenador: cada uno conserva lo suyo
{
  const dir = root('otro'); shop(dir, 'los-portales', { ...sale, fiscal:{ nif:'B12345674' } });
  const first = { token:'t', local:{ cliente:'los-portales', shop:'los-portales', hubSecret:'s1', aeat:{ pfxPath:'/lp.pfx' } } };
  const { config, save } = resolveConfig(first, other, dir);
  assert.deepEqual([config.shop, config.hubSecret, config.aeat], ['la-plaza', '', undefined]); assert.equal(save.clientes['los-portales'].aeat.pfxPath, '/lp.pfx');
  const back = resolveConfig(save, perfil, dir).config; assert.deepEqual([back.shop, back.hubSecret, back.aeat.pfxPath], ['los-portales', 's1', '/lp.pfx'], 'al volver recupera lo suyo');
  assert.ok(sameRestaurant({ fiscal:{ nif:'B12345674', tradeName:'Otro nombre' } }, perfil)); assert.ok(!sameRestaurant({ fiscal:{ nif:'A58818501', tradeName:'Los Portales' } }, perfil), 'manda el NIF'); assert.ok(!sameRestaurant({}, perfil));
}

// 6) En un local que ya funciona solo se pone el nombre y se rellena lo vacío
{
  const state = { settings:{ instantPaymentAll:false }, fiscal:{ enabled:true, nif:'', legalName:'La de siempre SL', series:'T', mode:'verifactu' }, invoices:[{}] };
  assert.equal(fillState(state, perfil, isDemo), true);
  assert.deepEqual([state.settings, state.fiscal], [{ instantPaymentAll:false, venueName:'Los Portales' }, { enabled:true, nif:'B12345674', legalName:'La de siempre SL', series:'T', mode:'verifactu', tradeName:'Los Portales Restaurante', address:'Plaza Mayor 1' }]);
  assert.equal(fillState(state, perfil, isDemo), false, 'la segunda vez no cambia nada');
  const fresh = { settings:{}, fiscal:{ series:'T' }, invoices:[] }; fillState(fresh, perfil, isDemo); assert.deepEqual([fresh.fiscal.series, fresh.fiscal.mode], ['LP', 'noverifactu'], 'sin facturas todavía, la serie y la modalidad son las del cliente');
  const chosen = { fiscal:{ series:'B', mode:'verifactu' } }; fillState(chosen, perfil, isDemo); assert.deepEqual([chosen.fiscal.series, chosen.fiscal.mode], ['B', 'verifactu'], 'salvo que el local haya elegido otras');
  // Lo que siga siendo de El Rincón pasa a ser del cliente; lo que alguien haya tocado, no
  const demo = extra => { const s = structuredClone({ menu:DEMO_MENU, tables:DEMO_TABLES, inventory:DEMO_INVENTORY, orders:[], ...extra }), changed = fillState(s, perfil, isDemo); return [changed, s.menu[0].name, s.tables.length, s.inventory.length]; };
  assert.deepEqual(demo({}), [true, 'Cafés', 2, 0]);
  assert.deepEqual(demo({ orders:[{ id:'o', tableId:'B2' }] }), [true, 'Cafés', 16, 0], 'con una cuenta abierta las mesas no se mueven');
  assert.deepEqual(demo({ menu:[{ name:'Mía', items:[] }], tables:DEMO_TABLES.slice(1), inventory:[{ id:'pan' }] }), [true, 'Mía', 15, 1]);
}

// 6 bis) Llega la carta de verdad a un ordenador que trabajaba con la de muestra
{
  const dish = (id, name, price, extra = {}) => ({ id, name, description:'', price, modifiers:[], ...extra });
  const sample = [{ id:'platos', name:'Platos', icon:'🍽️', items:[dish('merluza', 'Merluza', 15), dish('entrecot', 'Entrecot', 18)] }, { id:'cafes', name:'Cafés', icon:'☕', items:[dish('cafe-solo', 'Café solo', 1.3), dish('te', 'Té', 1.2)] }];
  const real = [{ id:'tostas', name:'Tostas', icon:'🍞', items:[dish('parisina', 'Tostada Parisina', 1.8, { allergens:['gluten'] })] }, { id:'cafes', name:'Cafés', icon:'☕', items:[dish('cafe-solo', 'Café solo', 1.4), dish('te', 'Té', 1.2)] }];
  const theirs = { ...perfil, carta:real, cartaMuestra:sample };
  const run = (menu, extra = {}) => { const s = structuredClone({ settings:{}, fiscal:{}, orders:[], recipes:[], inventory:[], menu, ...extra }); fillState(s, theirs, isDemo, DEMO_MENU); const once = JSON.stringify(s.menu); assert.equal(fillState(s, theirs, isDemo, DEMO_MENU), false); assert.equal(JSON.stringify(s.menu), once, 'la segunda vez no cambia nada'); return s.menu; };
  const names = menu => menu.map(c => `${c.name}: ${c.items.map(i => `${i.name} ${i.price}`).join(', ')}`);
  assert.deepEqual(run(sample), real, 'sin tocar: la suya tal cual'); assert.deepEqual(run(DEMO_MENU), real, 'también desde El Rincón');
  const used = structuredClone(sample); used[0].items[0].available = false; used[0].items[1].photo = '/media/x'; used[1].items[0].price = 1.25; used[1].items.push(dish('mosto', 'Mosto', 1.7)); used.push({ id:'mias', name:'Mías', icon:'⭐', items:[] });
  assert.deepEqual(names(run(used)), ['Tostas: Tostada Parisina 1.8', 'Cafés: Café solo 1.25, Té 1.2, Mosto 1.7', 'Platos: Entrecot 18', 'Mías: '], 'lo añadido o cambiado se queda; agotado no es cambiado');
  assert.deepEqual(names(run(sample, { recipes:[{ id:'r', menuItemId:'merluza' }] })), ['Tostas: Tostada Parisina 1.8', 'Cafés: Café solo 1.4, Té 1.2', 'Platos: Merluza 15'], 'un plato con receta tampoco se va');
  const own = [{ id:'mias', name:'Mías', icon:'⭐', items:[dish('mosto', 'Mosto', 1.7)] }]; assert.deepEqual(run(own), own, 'una carta sin nada de muestra no se toca');
  const without = structuredClone({ settings:{}, fiscal:{}, menu:sample }); fillState(without, { ...perfil, carta:real }, isDemo, DEMO_MENU); assert.deepEqual(without.menu, sample, 'ni la de un ejecutable sin carta propia');
}

// 7) Logo y pies del tique: del cliente hasta que el local ponga los suyos
{
  const seen = withTicketDefaults([{ id:'kitchen' }], perfil); assert.deepEqual(seen, [{ id:'kitchen' }, { logo:perfil.tique.logo, footerSale:'Vuelvan pronto', id:'cash' }]);
  const saved = withoutTicketDefaults([{ ...seen[1], address:'192.168.1.200' }], perfil); assert.deepEqual(saved, [{ id:'cash', address:'192.168.1.200' }], 'no se guarda una copia: así otro ejecutable puede cambiarlo');
  assert.equal(withTicketDefaults([{ id:'cash', footerSale:'El mío' }], perfil)[0].footerSale, 'El mío'); assert.equal(withoutTicketDefaults([{ id:'cash', footerSale:'El mío' }], perfil)[0].footerSale, 'El mío');
}

// 8) El servidor entero: ordenador con datos dudosos que después se traen desde la app
{
  const dir = root('servidor'), configFile = path.join(tmp, 'config.json');
  shop(dir, 'el-rincon', { menu:[{ id:'x', name:'Mía', items:[{ id:'mio', name:'Mi plato', price:7, modifiers:[] }] }], tables:[{ id:'Z9', area:'Patio', sort:0 }], orders:[], paid:[{ id:'viejo', tableId:'Z9', total:7, paidAt:1, items:[], method:'Efectivo' }], calls:[], inventory:[], settings:{ instantPaymentAll:true }, invoices:[] });
  fs.writeFileSync(configFile, JSON.stringify({ token:'token-de-prueba-123', local:{ shop:'el-rincon' } }));
  process.env.KOUZINA_BRIDGE_CONFIG = configFile; process.env.KOUZINA_PERFIL = path.join(tmp, 'perfil.json'); fs.writeFileSync(process.env.KOUZINA_PERFIL, JSON.stringify({ ...perfil, nube:{} }));
  const { createLocalServer, PERFIL } = await import('../bridge/kouzina-local.mjs'); assert.equal(PERFIL.nombre, 'Los Portales');
  const { config, save } = resolveConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')), PERFIL, dir); fs.writeFileSync(configFile, JSON.stringify(save));
  const { server } = await createLocalServer({ config, dataDir:path.join(dir, config.shop), listPrinters:async () => [], scan:async () => [], log:() => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`, get = async (url, init) => (await fetch(base + url, init)).json();
  const state = (await get('/api/state?shop=los-portales')).state;
  assert.deepEqual([state.settings.venueName, state.settings.targetFoodCostPct, state.menu[0].name, state.tables.map(t => t.id), state.inventory, state.fiscal.enabled, state.fiscal.mode, state.fiscal.nif, state.fiscal.series], ['Los Portales', 28, 'Cafés', ['M1', 'T1'], [], false, 'noverifactu', 'B12345674', 'LP']);
  const info = await get('/api/hub/info'); assert.deepEqual([info.shop, info.cliente, info.nombre, info.anterior.shop, info.anterior.cobros], ['los-portales', 'los-portales', 'Los Portales', 'el-rincon', 1]);
  await get('/api/hub/import', { method:'POST' });
  const after = (await get('/api/state?shop=los-portales')).state; assert.deepEqual([after.menu[0].name, after.tables[0].id, after.paid[0].id, after.settings.venueName, after.fiscal.nif], ['Mía', 'Z9', 'viejo', 'Los Portales', 'B12345674']);
  assert.equal((await get('/api/hub/info')).anterior, null); assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).local.anterior, undefined);
  assert.equal((await fetch(`${base}/api/hub/import`, { method:'POST' })).status, 409, 'solo una vez');
  server.closeAllConnections(); server.close();
}

// 8 bis) Instalador genérico al que ya se le puso «los-portales» a mano: deja de parecer El Rincón
{
  const { createLocalServer } = await import('../bridge/kouzina-local.mjs'), dataDir = path.join(root('a-mano'), 'los-portales');
  const open = async (profile, work) => {
    const { server } = await createLocalServer({ config:{ shop:'los-portales', token:'t' }, dataDir, perfil:profile, listPrinters:async () => [], scan:async () => [], log:() => {} });
    await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
    const act = async body => (await (await fetch(`${base}/api/action?shop=los-portales`, { method:'POST', body:JSON.stringify(body) })).json()).state;
    const state = (await (await fetch(`${base}/api/state?shop=los-portales`)).json()).state, result = work ? await work(act) : state;
    server.closeAllConnections(); await new Promise(r => server.close(r)); return result;
  };
  const before = await open(null, async act => {
    const { orders } = await act({ type:'table.item.add', tableId:'B1', item:{ itemId:'cafe', name:'Café', qty:1, unitPrice:1.5, lineTotal:1.5, modifiers:[] } });
    return act({ type:'table.account.close', tableId:'B1', orderIds:orders.map(o => o.id), method:'Efectivo' });
  });
  assert.deepEqual([before.menu[0].name, before.tables.length, before.paid.length], ['Desayunos', 16, 1]);
  const after = await open(perfil); assert.deepEqual([after.menu[0].name, after.tables.map(t => t.id), after.inventory, after.paid.length, after.settings.venueName, after.fiscal.mode], ['Cafés', ['M1', 'T1'], [], 1, 'Los Portales', 'noverifactu']);
  assert.deepEqual((await open(perfil)).menu, after.menu); assert.equal(perfil.carta[0].items.length, 1);
}

// 9) Primera conexión con la nube: nadie pierde lo que ya tenía
{
  const { createLocalServer, createDiskStorage } = await import('../bridge/kouzina-local.mjs'), { RestaurantRoom } = await import('../src/worker.js');
  const mine = [{ id:'x', name:'Mía', items:[{ id:'mio', name:'Mi plato', price:7, modifiers:[] }] }], web = [{ id:'w', name:'De la web', items:[{ id:'web', name:'Plato web', price:9, modifiers:[] }] }];
  const paid = (id, paidAt) => ({ id, tableId:'M1', total:5, paidAt, items:[], method:'Efectivo' }), order = id => ({ id, tableId:'M1', total:4, items:[], status:'new', createdAt:1 });
  let n = 0;
  const connect = async (local, cloud) => {
    const dir = root(`nube-${++n}`), online = createDiskStorage(path.join(dir, 'nube'));
    const room = new RestaurantRoom({ id:{ toString:() => 'nube' }, storage:online, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} }, { KOUZINA_HUB_SECRET:'maestra' });
    await room.ready; Object.assign(room.state, cloud);
    if (local) { const st = createDiskStorage(path.join(dir, 'los-portales')); const seeded = new RestaurantRoom({ id:{ toString:() => 'l' }, storage:st, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} }, {}); await seeded.ready; await st.put('state', { ...seeded.state, ...local }); }
    const { server } = await createLocalServer({ config:{ shop:'los-portales', token:'t', cloudUrl:'https://nube.example', hubSecret:'maestra', syncIntervalMs:3600000 }, dataDir:path.join(dir, 'los-portales'), cloudFetch:async (url, init) => room.fetch(new Request(url, init)), listPrinters:async () => [], scan:async () => [], log:() => {} });
    await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
    const { cloud:status } = await (await fetch(`${base}/api/hub/sync`, { method:'POST' })).json(); assert.equal(status.lastError, '');
    const { state } = await (await fetch(`${base}/api/state?shop=los-portales`)).json(); server.closeAllConnections(); server.close();
    assert.deepEqual([room.state.menu, room.state.paid], [state.menu, state.paid], 'la nube recibe la copia');
    return { state, saved:JSON.parse(fs.readFileSync(path.join(dir, 'los-portales', '__alta.json'), 'utf8')) };
  };
  const see = s => [s.menu[0].name, s.tables.length, s.paid.map(p => p.id), s.orders.map(o => o.id), s.settings.venueName, s.fiscal.nif];
  // El local traía ventas y carta propia, y su nube está sin estrenar
  const a = await connect({ menu:mine, tables:[{ id:'Z9', area:'Patio', sort:0 }], paid:[paid('l1', 10)], orders:[order('abierta')], expenses:[{ id:'g', amount:3 }] }, {});
  assert.deepEqual(see(a.state), ['Mía', 1, ['l1'], ['abierta'], 'Los Portales', 'B12345674']); assert.equal(a.state.expenses.length, 1); assert.deepEqual([a.saved.local.paid.length, a.saved.nube.menu[0].name], [1, 'Desayunos']);
  // Ordenador nuevo y carta preparada en la web: manda la web, con las mesas del cliente y sin el inventario de muestra
  const b = (await connect(null, { menu:web, settings:{ instantPaymentAll:false } })).state;
  assert.deepEqual(see(b), ['De la web', 2, [], [], 'Los Portales', 'B12345674']); assert.deepEqual([b.inventory, b.settings.instantPaymentAll, b.fiscal.mode], [[], false, 'noverifactu']);
  // Los dos han trabajado: se juntan cobros y pedidos, y lo ya cobrado no vuelve a salir abierto
  // (en el estado quedan los cobros de los últimos días; los demás están en el libro de ventas)
  const now = Date.now(), c = (await connect({ menu:mine, paid:[paid('l1', now - 3000), paid('w9', now - 1000), paid('w8', 30)], orders:[order('l2')] }, { menu:web, paid:[paid('w1', now - 2000)], orders:[order('w2'), order('w8'), order('w9')] })).state;
  assert.deepEqual([c.menu[0].name, c.paid.map(p => p.id), c.orders.map(o => o.id).sort(), c.libro.cobros], ['De la web', ['w9', 'w1', 'l1'], ['l2', 'w2'], 4]);
}

fs.rmSync(tmp, { recursive:true, force:true });
console.log('Kouzina Local con perfil de cliente: OK');
process.exit(0);
