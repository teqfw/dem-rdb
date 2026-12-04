import {demNamespace, acquireDemSchema} from './fixture/Dem/Discovery.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import Container from '@teqfw/di';

const conformanceContainer = new Container({namespaces:[{prefix:'TeqFw_Dem_',target:demNamespace.dirAbs,defaultExt:'.mjs'}]});
const {register} = await conformanceContainer.get('TeqFw_Dem_Conformance_Repository$');
const {schema:valueSchema,map:valueMap,exercise} = await conformanceContainer.get('TeqFw_Dem_Conformance_Values$');
const {schema:atomicSchema,exercise:exerciseAtomic} = await conformanceContainer.get('TeqFw_Dem_Conformance_Atomic$');


/** @param {any} options */
async function open({schema,map,schemas,trustedPackages=[],filename=':memory:',createSchema=true,client='sqlite3',pool={min:1,max:1}}) {
    const c = new Container({namespaces:[
        {prefix:'TeqFw_Dem_',target:demNamespace.dirAbs,defaultExt:'.mjs'},
        {prefix:'TeqFw_Dem_RDb_',target:new URL('../src', import.meta.url).pathname,defaultExt:'.mjs'},
    ]});
    const registry=await c.get('TeqFw_Dem_Registry$');
    registry.register((await c.get('TeqFw_Dem_RDb_Type_Vector_Provider$')).getDefinitions());registry.finalize();
    const compiler = await c.get('TeqFw_Dem_Compile$');
    const compilation = await compiler.exec({schemas:schemas ?? [{packageName:'test',filename:'schema.json',document:schema}],trustedPackages,...(map ? {map:{packageName:'test',filename:'map.json',document:map}} : {})});
    const {model} = compilation;
    const vectorHandler=await c.get('TeqFw_Dem_RDb_Type_Vector_Handler$');
    const runtime=await (await c.get('TeqFw_Dem_Repository_Runtime$')).bind({model,registry,handlers:[vectorHandler]});
    const connection = await c.get('TeqFw_Dem_RDb_Connection$');
    await connection.init({client,connection:{filename},useNullAsDefault:true,pool});
    const db = connection.getClient();
    const adapter = await c.get('TeqFw_Dem_RDb_Adapter$');
    const provider = await adapter.open({model,connection,runtime});
    if (createSchema) await provider.createSchema();
    return {provider,model,compilation,compiler,adapter,db,connection,runtime,selection:await c.get('TeqFw_Dem_Dto_Query_Selection__Factory$'),close:()=>connection.disconnect()};
}
register({test,assert,open});

for (const client of ['sqlite3','better-sqlite3']) test(`${client} initializes and reopens the same model with ordinary DEM history tables`,async()=>{
    const directory=await mkdtemp(join(tmpdir(),'dem-rdb-history-'));
    const filename=join(directory,'history.sqlite');
    const infrastructure = await acquireDemSchema(conformanceContainer);
    const schemas=[
        {packageName:'@example/app',filename:'etc/dem-schema.json',document:{$format:2,$namespace:'/app/',item:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'name',type:{name:'text'}}]}}},
        infrastructure,
    ];
    const first=await open({schemas,trustedPackages:['@teqfw/dem'],filename,createSchema:false,client});
    let second;
    try {
        await assert.rejects(()=>first.provider.get({path:'/app/item'}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
        await assert.rejects(()=>first.provider.execute({operations:[]}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
        const initial=await first.provider.initialize({scope:'test-scope',compilation:first.compilation});
        assert.equal(initial.created,true);
        assert.equal(initial.application.scope,'test-scope');
        assert.equal(initial.application.source_id,null);
        assert.equal(initial.application.target_id,initial.snapshot.id);
        assert.equal(initial.application.outcome,'confirmed');
        assert.match(initial.application.evidence,/created or verified/i);
        assert.equal(initial.snapshot.canonical,JSON.stringify(first.compilation.canonical));
        assert.equal(initial.snapshot.fingerprint,first.compilation.fingerprint);
        assert.equal(initial.snapshot.canonicalization,'dem-logical-1/dem-sha256-1');
        const items=await first.provider.get({path:'/app/item'});
        const saved=(await items.create({record:{name:'Ada'}})).record;
        assert.equal((await items.read({key:{kind:'primary',values:{id:saved.id}}})).record.name,'Ada');
        assert.deepEqual((await first.provider.execute({operations:[{path:'/app/item',method:'list',params:{selection:{}}}]})).results[0],{records:[saved]});
    } finally { await first.provider.close(); await first.close(); }

    second=await open({schemas,trustedPackages:['@teqfw/dem'],filename,createSchema:false,client});
    try {
        const reopened=await second.provider.initialize({scope:'test-scope',compilation:second.compilation});
        assert.equal(reopened.created,false);
        assert.equal(reopened.snapshot.fingerprint,second.compilation.fingerprint);
        assert.equal(reopened.application.outcome,'confirmed');
        const items=await second.provider.get({path:'/app/item'});
        assert.deepEqual((await items.list({selection:{}})).records,[{id:'1',name:'Ada'}]);
        assert.equal((await (await second.provider.get({path:'/dem/application'})).list({selection:{}})).records.length,1);
        const tables=await second.db('sqlite_master').select('name').where('type','table').whereNot('name','like','sqlite_%').orderBy('name');
        assert.deepEqual(tables.map((/** @type {{name:string}} */ row)=>row.name),['app_item','dem_application','dem_snapshot']);
        assert.deepEqual((await second.db.raw('SELECT name FROM pragma_table_info(?)',['app_item'])).map((/** @type {{name:string}} */ row)=>row.name),['id','name']);
        assert.deepEqual((await second.db.raw('SELECT name FROM pragma_table_info(?)',['dem_application'])).map((/** @type {{name:string}} */ row)=>row.name),['id','scope','source_id','target_id','outcome','evidence']);
        assert.deepEqual((await second.db.raw('SELECT name FROM pragma_table_info(?)',['dem_snapshot'])).map((/** @type {{name:string}} */ row)=>row.name),['id','canonical','fingerprint','canonicalization','provenance']);

        const changed=await second.compiler.exec({schemas:[
            {...schemas[0],document:{$format:2,$namespace:'/app/',item:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'name',type:{name:'text'}},{name:'category',type:{name:'text'}}]}}},
            schemas[1],
        ],trustedPackages:['@teqfw/dem']});
        const changedBackend=await second.adapter.open({model:changed.model,connection:second.connection});
        const snapshotsBefore=(await (await second.provider.get({path:'/dem/snapshot'})).list({selection:{}})).records;
        const applicationsBefore=(await (await second.provider.get({path:'/dem/application'})).list({selection:{}})).records;
        await assert.rejects(()=>changedBackend.initialize({scope:'test-scope',compilation:changed}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
        await changedBackend.close();
        assert.deepEqual((await (await second.provider.get({path:'/app/item'})).list({selection:{}})).records,[{id:'1',name:'Ada'}]);
        assert.deepEqual((await (await second.provider.get({path:'/dem/snapshot'})).list({selection:{}})).records,snapshotsBefore);
        assert.deepEqual((await (await second.provider.get({path:'/dem/application'})).list({selection:{}})).records,applicationsBefore);
    } finally { await second.provider.close(); await second.close(); await rm(directory,{recursive:true,force:true}); }
});

test('schema creation is explicit and rejects an existing target', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'name',type:{name:'text'}}]}}});
    try {
        await assert.rejects(env.provider.createSchema(), {name:'DemRepositoryError',code:'CONFLICT'});
        const repo = await env.provider.get({path:'/app/item'});
        assert.deepEqual(await repo.create({record:{name:'preserved'}}), {record:{name:'preserved'}});
    } finally { await env.close(); }
});

test('unsupported model is rejected before database effects', async () => {
    const c = new Container({namespaces:[
        {prefix:'TeqFw_Dem_',target:demNamespace.dirAbs,defaultExt:'.mjs'},
        {prefix:'TeqFw_Dem_RDb_',target:new URL('../src',import.meta.url).pathname,defaultExt:'.mjs'},
    ]});
    (await c.get('TeqFw_Dem_Registry$')).finalize();
    const compiler = await c.get('TeqFw_Dem_Compile$');
    const compiled=await compiler.exec({schemas:[{packageName:'test',filename:'schema.json',document:{$format:2,$namespace:'/app/',record:{attributes:[{name:'data',type:{name:'json'}}]}}}]});
    const unsupported=structuredClone(compiled.model);
    unsupported.entities['/app/record'].attributes[0].type.name='unsupported';
    const connection = await c.get('TeqFw_Dem_RDb_Connection$');
    await connection.init({client:'sqlite3',connection:{filename:':memory:'},useNullAsDefault:true,pool:{min:1,max:1}});
    const db = connection.getClient();
    try {
        const adapter = await c.get('TeqFw_Dem_RDb_Adapter$');
        await assert.rejects(adapter.open({model:unsupported,connection}), {name:'DemRepositoryError',code:'UNSUPPORTED'});
        const longPath=await compiler.exec({schemas:[{packageName:'test',filename:'long.json',document:{$format:2,$namespace:`/${'a'.repeat(256)}/`,item:{attributes:[{name:'value',type:{name:'text'}}]}}}]});
        await assert.rejects(adapter.open({model:longPath.model,connection}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
        assert.deepEqual(await db('sqlite_master').select('name').where('type','table'), []);
    } finally { await connection.disconnect(); }
});

test('repository provider obtains the model and connection from its host configuration', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'name',type:{name:'text'}}]}}});
    try {
        const Provider = (await import('../src/Provider.mjs')).default;
        let calls = 0;
        const provider = new Provider({configuration:{get:async () => { calls++; return {}; }},connection:env.connection,adapter:{open:async () => ({...env.provider,initialize:async (/** @type {any} */ {scope,compilation})=>({created:false,scope,fingerprint:compilation.fingerprint})})},errors:{create:(/** @type {{code:string,message:string}} */ {code,message})=>Object.assign(new Error(message),{code})}});
        const repo = await provider.get({path:'/app/item'});
        await repo.create({record:{name:'Ada'}});
        assert.deepEqual(await provider.initialize({scope:'test',compilation:env.compilation}),{created:false,scope:'test',fingerprint:env.compilation.fingerprint});
        assert.equal((await provider.get({path:'/app/item'})) !== null, true);
        assert.equal(calls, 1);
    } finally { await env.close(); }
});

test('canonical nested Format 2 paths resolve', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/catalog/',item:{attributes:[{name:'name',type:{name:'text'}}]}}});
    try {
        const repo = await env.provider.get({path:'/app/catalog/item'});
        assert.deepEqual(await repo.create({record:{name:'ok'}}), {record:{name:'ok'}});
    } finally { await env.close(); }
});

test('CFG, real DI routing and independent Providers share owned Connections safely', async()=>{
    const c=new Container({
        namespaces:[
            {prefix:'TeqFw_Cfg_',target:new URL('.',import.meta.resolve('@teqfw/cfg/src/Loader.mjs')).pathname,defaultExt:'.mjs'},
            {prefix:'TeqFw_Dem_',target:demNamespace.dirAbs,defaultExt:'.mjs'},
            {prefix:'TeqFw_Dem_RDb_',target:new URL('../src',import.meta.url).pathname,defaultExt:'.mjs'},
            {prefix:'Test_',target:new URL('./fixture',import.meta.url).pathname,defaultExt:'.mjs'},
        ],
        preprocessors:['Test_Dem_Preprocessor$'],
    });
    const bootstrap=[];
    const loader=await c.get('TeqFw_Cfg_Loader$');
    await loader.load([{id:'fixture',load:async()=>Object.entries({
        TEQFW_DEM_RDB__CLIENT:'sqlite3',
        TEQFW_DEM_RDB__FILENAME:':memory:',
        TEQFW_DEM_RDB__USE_NULL_AS_DEFAULT:true,
        TEQFW_DEM_RDB__EXTRA:{pool:{min:1,max:1}},
        TEQFW_DEM_RDB__MAIN_CLIENT:'sqlite3',
        TEQFW_DEM_RDB__MAIN_FILENAME:':memory:',
        TEQFW_DEM_RDB__MAIN_EXTRA:{pool:{min:1,max:1},useNullAsDefault:true},
        TEQFW_DEM_RDB__OTHER_CLIENT:'sqlite3',
        TEQFW_DEM_RDB__OTHER_FILENAME:':memory:',
        TEQFW_DEM_RDB__OTHER_EXTRA:{pool:{min:1,max:1},useNullAsDefault:true},
    }).map(([key,value])=>({key,value}))}]);
    bootstrap.push('cfg-loaded');
    const config=await c.get('TeqFw_Dem_RDb_Config$');
    assert.equal(config.get().client,'sqlite3');
    assert.equal(config.get('main').connection.filename,':memory:');
    assert.equal(config.get('other').connection.filename,':memory:');
    const main=await c.get('Test_Dem_Connection_Main$'),other=await c.get('Test_Dem_Connection_Other$');
    const fallback=await c.get('TeqFw_Dem_RDb_Connection$');
    const transientA=await c.get('TeqFw_Dem_RDb_Connection$$'),transientB=await c.get('TeqFw_Dem_RDb_Connection$$');
    const initializationBackends=[];
    let consumerA,consumerB;
    let primaryError,primaryFailed=false;
    try {
    await main.init(config.get('main'));
    await other.init(config.get('other'));
    await fallback.init(config.get());
    await transientA.init(config.get());
    await transientB.init(config.get());
    bootstrap.push('connections-ready');
    assert.notEqual(transientA,transientB);
    assert.notEqual(main,other);
    assert.notEqual(fallback,main);
    const registry=await c.get('TeqFw_Dem_Registry$');registry.finalize();
    const compiler=await c.get('TeqFw_Dem_Compile$');
    const modelA=(await compiler.exec({schemas:[{packageName:'fixture',filename:'a.json',document:{$format:2,$namespace:'/same/',item:{attributes:[{name:'name',type:{name:'text'}}]}}}]})).model;
    const modelB=(await compiler.exec({schemas:[{packageName:'fixture',filename:'b.json',document:{$format:2,$namespace:'/other/',item:{attributes:[{name:'count',type:{name:'integer'}}]}}}]})).model;
    const runtimeFactory=await c.get('TeqFw_Dem_Repository_Runtime$');
    const runtimeA=runtimeFactory.bind({model:modelA,registry}),runtimeB=runtimeFactory.bind({model:modelB,registry});
    bootstrap.push('models-bound');
    const placementA=await c.get('Test_Dem_Config_A$'),placementB=await c.get('Test_Dem_Config_B$');
    placementA.init({model:modelA,runtime:runtimeA});placementB.init({model:modelB,runtime:runtimeB});
    const adapter=await c.get('TeqFw_Dem_RDb_Adapter$');
    for(const placement of [placementA,placementB]) {
        const options=await placement.get();
        const backend=await adapter.open({...options,connection:main});
        const acquired={backend,closed:false};
        initializationBackends.push(acquired);
        let schemaError,closeError,schemaFailed=false,closeFailed=false;
        try { await backend.createSchema(); } catch(error) { schemaFailed=true; schemaError=error; }
        try { await backend.close(); acquired.closed=true; } catch(error) { closeFailed=true; closeError=error; }
        if(schemaFailed && closeFailed)throw new AggregateError([schemaError,closeError],'Schema initialization and backend close failed.',{cause:schemaError});
        if(schemaFailed)throw schemaError;
        if(closeFailed)throw closeError;
    }
    bootstrap.push('schemas-ready');
    const bootstrapClientAccesses=main.getClientCalls();
        consumerA=await c.get('Test_Dem_Consumer_A$');
        consumerB=await c.get('Test_Dem_Consumer_B$');
        bootstrap.push('consumers-active');
        assert.deepEqual(bootstrap,['cfg-loaded','connections-ready','models-bound','schemas-ready','consumers-active']);
        assert.equal(consumerA.provider,consumerA.batch);
        assert.equal(consumerB.provider,consumerB.batch);
        assert.notEqual(consumerA.provider,consumerB.provider);
        const repoA=await consumerA.provider.get({path:'/same/item'});
        assert.equal(main.getClientCalls(),bootstrapClientAccesses+1);
        await repoA.create({record:{name:'Ada'}});
        const batchB=await consumerB.batch.execute({operations:[{path:'/other/item',method:'create',params:{record:{count:7}}}]});
        assert.equal(main.getClientCalls(),bootstrapClientAccesses+2);
        assert.equal(batchB.results[0].record.count,'7');
        assert.deepEqual((await repoA.list({selection:{}})).records,[{name:'Ada'}]);
        assert.deepEqual((await (await consumerB.provider.get({path:'/other/item'})).list({selection:{}})).records,[{count:'7'}]);
        assert.notEqual(initializationBackends[0].backend,initializationBackends[1].backend);
        const consumerOther=await c.get('Test_Dem_Consumer_Other$');
        assert.equal(consumerOther.connection,other);
        assert.notEqual(other.getClient(),main.getClient());
        assert.notEqual(fallback.getClient(),main.getClient());
        assert.notEqual(transientA.getClient(),transientB.getClient());
        await consumerA.provider.close();
        await assert.rejects(repoA.list({selection:{}}),{code:'STORAGE'});
        assert.deepEqual((await (await consumerB.provider.get({path:'/other/item'})).list({selection:{}})).records,[{count:'7'}]);
        assert.equal(main.getClient().client.config.client,'sqlite3');
    } catch(error) {
        primaryFailed=true;
        primaryError=error;
    } finally {
        /** @type {unknown[]} */
        const failures=[];
        /** @param {string} label @param {() => Promise<unknown>} operation */
        const close=async(label,operation)=>{try {await operation();} catch(error) {failures.push(new Error(`${label} failed during fixture cleanup.`,{cause:error}));}};
        for(const [label,provider] of [['Provider A',consumerA?.provider],['Provider B',consumerB?.provider]])if(provider)await close(label,()=>provider.close());
        for(const [index,item] of initializationBackends.entries())if(!item.closed)await close(`Initialization backend ${index+1}`,()=>item.backend.close());
        for(const [label,connection] of [['main Connection',main],['other Connection',other],['fallback Connection',fallback],['transient Connection A',transientA],['transient Connection B',transientB]])await close(label,()=>connection.disconnect());
        if(failures.length) {
            if(primaryFailed)throw new AggregateError([primaryError,...failures],'Fixture failed and one or more cleanup operations failed.',{cause:primaryError});
            throw new AggregateError(failures,'Fixture bootstrap cleanup failed.');
        }
    }
    if(primaryFailed)throw primaryError;
});

test('DI routing rejects an unmatched repository consumer',async()=>{
    const c=new Container({namespaces:[
        {prefix:'Test_',target:new URL('./fixture',import.meta.url).pathname,defaultExt:'.mjs'},
    ],preprocessors:['Test_Dem_Preprocessor$']});
    await assert.rejects(c.get('Test_Dem_Consumer_Unmatched$'),/explicit fixture consumer/);
});

test('partial connection bootstrap failure disconnects every resolved Connection',async()=>{
    const c=new Container({namespaces:[
        {prefix:'TeqFw_Cfg_',target:new URL('.',import.meta.resolve('@teqfw/cfg/src/Loader.mjs')).pathname,defaultExt:'.mjs'},
        {prefix:'TeqFw_Dem_RDb_',target:new URL('../src',import.meta.url).pathname,defaultExt:'.mjs'},
        {prefix:'Test_',target:new URL('./fixture',import.meta.url).pathname,defaultExt:'.mjs'},
    ]});
    const loader=await c.get('TeqFw_Cfg_Loader$');
    await loader.load([{id:'failure',load:async()=>[
        {key:'TEQFW_DEM_RDB__MAIN_CLIENT',value:'sqlite3'},
        {key:'TEQFW_DEM_RDB__MAIN_FILENAME',value:':memory:'},
        {key:'TEQFW_DEM_RDB__MAIN_EXTRA',value:{pool:{min:1,max:1}}},
        {key:'TEQFW_DEM_RDB__BROKEN_CLIENT',value:'not-a-knex-client'},
    ]}]);
    const config=await c.get('TeqFw_Dem_RDb_Config$');
    const main=await c.get('Test_Dem_Connection_Main$'),broken=await c.get('Test_Dem_Connection_Other$');
    try {
        await main.init(config.get('main'));
        await assert.rejects(broken.init(config.get('broken')),/Unknown configuration option/);
    } finally {
        const results=await Promise.allSettled([main.disconnect(),broken.disconnect()]);
        const failures=results.filter(result=>result.status==='rejected').map(result=>result.reason);
        if(failures.length)throw new AggregateError(failures,'Fixture Connection cleanup failed.');
    }
    assert.throws(()=>main.getClient());
    assert.throws(()=>broken.getClient());
});

test('writes fail before effects when foreign keys have been disabled', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'name',type:{name:'text'}}]}}});
    try {
        const repo = await env.provider.get({path:'/app/item'});
        await env.db.raw('PRAGMA foreign_keys = OFF');
        await assert.rejects(repo.create({record:{name:'unsafe'}}), {name:'DemRepositoryError',code:'UNSUPPORTED'});
        const rows = await env.db('sqlite_master').select('name').where('type','table');
        assert.equal(rows.length,1);
        await env.db.raw('PRAGMA foreign_keys = ON');
        assert.deepEqual(await repo.list({selection:{}}),{records:[]});
    } finally { await env.close(); }
});

test('declared DEM indexes project to ordered SQLite index columns', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'a',type:{name:'text'}},{name:'b',type:{name:'integer'}}],indexes:{lookup:{attributes:['b','a']}}}}});
    try {
        const index = await env.db('sqlite_master').select('name').where({type:'index'}).first();
        assert.ok(index);
        const columns = await env.db.raw('SELECT name FROM pragma_index_info(?) ORDER BY seqno',[index.name]);
        assert.deepEqual(columns.map((/** @type {{name:string}} */ row) => row.name),['b','a']);
    } finally { await env.close(); }
});

test('unique key and index may share a logical name', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'a',type:{name:'text'}},{name:'b',type:{name:'text'}}],uniqueKeys:{lookup:['a']},indexes:{lookup:{attributes:['b']}}}}});
    try {
        const indexes = await env.db('sqlite_master').select('name').where({type:'index'});
        assert.equal(indexes.length,2);
        const repo = await env.provider.get({path:'/app/item'});
        await repo.create({record:{a:'a',b:'b'}});
        await assert.rejects(repo.create({record:{a:'a',b:'c'}}),{code:'CONFLICT'});
    } finally { await env.close(); }
});

test('provider rejects a missing or incompatible physical table', async () => {
    const env = await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'name',type:{name:'text'}}]}}});
    try {
        const physical = 'app_item';
        await env.db.schema.dropTable(physical);
        await assert.rejects(env.provider.get({path:'/app/item'}),{code:'UNSUPPORTED'});
        await env.db.schema.createTable(physical, /** @param {any} table */ table => table.integer('name'));
        await assert.rejects(env.provider.get({path:'/app/item'}),{code:'UNSUPPORTED'});
    } finally { await env.close(); }
});

test('provider rejects missing uniqueness and foreign key constraints', async () => {
    const schema = {$format:2,$namespace:'/app/',
        parent:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'name',type:{name:'text'}}],uniqueKeys:{name:['name']}},
        child:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'owner',type:{name:'ref'}}],relations:{owner:{attributes:['owner'],target:{path:'/app/parent',attributes:['id']}}}},
    };
    const env = await open({schema});
    try {
        const parentTable = 'app_parent';
        const childTable = 'app_child';
        await env.db.schema.raw('DROP INDEX ??', [`${parentTable}_u_name`]);
        await assert.rejects(env.provider.get({path:'/app/parent'}),{code:'UNSUPPORTED'});
        await env.db.schema.dropTable(childTable);
        await env.db.schema.createTable(childTable, /** @param {any} table */ table => { table.increments('id'); table.integer('owner').notNullable(); });
        await assert.rejects(env.provider.get({path:'/app/child'}),{code:'UNSUPPORTED'});
    } finally { await env.close(); }
});


test('DEM foreign-key actions apply to multilevel delete/update and are validated on reopen',async()=>{
    const schema={$format:2,$namespace:'/app/',
        parent:{attributes:[{name:'id',type:{name:'identity'},generation:true}]},
        child:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'parent_id',type:{name:'ref'}}],relations:{parent:{attributes:['parent_id'],onDelete:'cascade',onUpdate:'cascade',target:{path:'/app/parent',attributes:['id']}}}},
        grandchild:{attributes:[{name:'id',type:{name:'identity'},generation:true},{name:'child_id',type:{name:'ref'}}],relations:{child:{attributes:['child_id'],onDelete:'cascade',onUpdate:'cascade',target:{path:'/app/child',attributes:['id']}}}},
    };
    const env=await open({schema});
    let defaultBackend;
    try {
        const parent=(await (await env.provider.get({path:'/app/parent'})).create({record:{}})).record;
        const child=(await (await env.provider.get({path:'/app/child'})).create({record:{parent_id:parent.id}})).record;
        const grandchild=(await (await env.provider.get({path:'/app/grandchild'})).create({record:{child_id:child.id}})).record;
        await env.db('app_parent').where({id:parent.id}).update({id:20});
        assert.equal((await env.db('app_child').where({id:child.id}).first()).parent_id,20);
        await env.db('app_child').where({id:child.id}).update({id:30});
        assert.equal((await env.db('app_grandchild').where({id:grandchild.id}).first()).child_id,30);
        defaultBackend=await env.adapter.open({model:env.model,connection:env.connection,runtime:env.runtime});
        await defaultBackend.get({path:'/app/child'});
        await defaultBackend.close();
        defaultBackend=undefined;
        await env.db('app_parent').where({id:20}).delete();
        assert.equal(Number((await env.db('app_child').count({count:'*'}).first()).count),0);
        assert.equal(Number((await env.db('app_grandchild').count({count:'*'}).first()).count),0);
    } finally {
        if(defaultBackend) await defaultBackend.close();
        await env.close();
    }
});

test('repository update returns values changed by a self-referential cascade',async()=>{
    const schema={$format:2,$namespace:'/app/',node:{
        attributes:[{name:'id',type:{name:'integer'}},{name:'code',type:{name:'text'}},{name:'parent',type:{name:'text'}}],
        primaryKey:['id'],uniqueKeys:{by_code:['code']},
        relations:{parent:{attributes:['parent'],onUpdate:'cascade',target:{path:'/app/node',attributes:['code']}}},
    }};
    const env=await open({schema});
    try {
        const repo=await env.provider.get({path:'/app/node'});
        await repo.create({record:{id:'1',code:'old',parent:'old'}});
        const updated=await repo.update({key:{kind:'primary',values:{id:'1'}},changes:{code:'new'}});
        assert.deepEqual(updated.record,{id:'1',code:'new',parent:'new'});
        assert.deepEqual((await repo.read({key:{kind:'primary',values:{id:'1'}}})).record,updated.record);
    } finally {await env.close();}
});

test('SQLite rejects stored constraints with altered semantics', async () => {
    const schema = {$format:2,$namespace:'/app/',
        parent:{attributes:[{name:'id',type:{name:'integer'}}],primaryKey:['id']},
        item:{attributes:[
            {name:'id',type:{name:'integer'}},
            {name:'state',type:{name:'enum',params:{values:['open']}}},
            {name:'parent_id',type:{name:'integer'}},
        ],primaryKey:['id'],relations:{parent:{attributes:['parent_id'],target:{path:'/app/parent',attributes:['id']}}}},
    };
    const env = await open({schema});
    const path = '/app/item';
    try {
        const {sql} = await env.db('sqlite_master').where({type:'table',name:'app_item'}).first('sql');
        const replaceLayout = async (/** @type {string} */ ddl) => {
            assert.notEqual(ddl,sql);
            await env.db.schema.dropTable('app_item');
            await env.db.raw(ddl);
        };
        await replaceLayout(sql.replace('`state` text','`state` text COLLATE NOCASE'));
        await env.db('app_parent').insert({id:1});
        await env.db('app_item').insert({id:1,state:'OPEN',parent_id:1});
        await assert.rejects(env.provider.get({path}),{code:'UNSUPPORTED'});

        const expected = "constraint app_item_e_state check (`state` in ('open'))";
        await replaceLayout(sql.replace(expected, `/* ${expected} */ constraint app_item_e_state check (1)`));
        await assert.rejects(env.provider.get({path}),{code:'UNSUPPORTED'});

        await replaceLayout(sql.replace('`parent_id` integer','`parent_id` integer COLLATE NOCASE'));
        await env.provider.get({path});

        await replaceLayout(sql.replace('references `app_parent`(`id`)', 'references `app_parent`(`id`) DEFERRABLE INITIALLY DEFERRED'));
        await assert.rejects(env.provider.get({path}),{code:'UNSUPPORTED'});

        await env.db.schema.dropTable('app_item');
        await env.db.raw(sql);
        const repo = await env.provider.get({path});
        await env.db.raw('PRAGMA defer_foreign_keys = ON');
        await assert.rejects(repo.create({record:{id:'1',state:'open',parent_id:'1'}}),{code:'UNSUPPORTED'});
        assert.deepEqual(await env.db('app_item').select('*'),[]);
    } finally { await env.close(); }
});

for (const client of ['sqlite3','better-sqlite3']) test(`${client} vectors use JSON TEXT and preserve input numeric precision after reopening`,async t=>{
    const schema={$format:2,$namespace:'/app/',item:{attributes:[
        {name:'id',type:{name:'integer'}},
        {name:'embedding',type:{name:'teqfw.dem_rdb.vector',params:{dimensions:2}},nullable:true},
    ],primaryKey:['id']}};
    const directory=await mkdtemp(join(tmpdir(),'dem-rdb-vector-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const filename=join(directory,'vectors.sqlite');
    const infrastructure=await acquireDemSchema(conformanceContainer);
    const schemas=[{packageName:'@example/app',filename:'etc/dem-schema.json',document:schema},infrastructure];
    const options={schemas,trustedPackages:['@teqfw/dem'],filename,createSchema:false,client};
    const scope='sqlite-vector';
    const env=await open(options);
    const updated=[0.2,2.345678901234567];
    try {
        assert.equal((await env.provider.initialize({scope,compilation:env.compilation})).created,true);
        const column=(await env.db.raw('PRAGMA table_info(app_item)')).find((/** @type {{name:string,type:string}} */ item)=>item.name==='embedding');
        assert.equal(column.type.toUpperCase(),'TEXT');
        const repo=await env.provider.get({path:'/app/item'});
        const input=[-0,1.2345678901234567];
        const created=await repo.create({record:{id:'1',embedding:input}});
        input[0]=9;
        assert.deepEqual(created.record.embedding,[-0,1.2345678901234567]);
        assert.deepEqual((await repo.read({key:{kind:'primary',values:{id:'1'}}})).record,created.record);
        await repo.update({key:{kind:'primary',values:{id:'1'}},changes:{embedding:updated}});
        assert.deepEqual((await repo.read({key:{kind:'primary',values:{id:'1'}}})).record.embedding,updated);
        await repo.create({record:{id:'2',embedding:null}});
        assert.equal((await repo.read({key:{kind:'primary',values:{id:'2'}}})).record.embedding,null);
        await assert.rejects(env.provider.execute({operations:[
            {path:'/app/item',method:'update',params:{key:{kind:'primary',values:{id:'1'}},changes:{embedding:[3,4]}}},
            {path:'/app/item',method:'create',params:{record:{id:'2',embedding:[5,6]}}},
        ]}),{code:'CONFLICT'});
        const stored=await env.db('app_item').where({id:'1'}).first('embedding');
        assert.equal(typeof stored.embedding,'string');
        assert.deepEqual(JSON.parse(stored.embedding),updated);
        await assert.rejects(repo.create({record:{id:'2',embedding:[1]}}),{code:'INVALID_INPUT'});
        await assert.rejects(repo.list({selection:{where:{kind:'call',operator:'eq',args:[{kind:'attr',name:'embedding'},{kind:'value',value:[0.2,2.345678901234567]}]}}}),{code:'INVALID_INPUT'});
    } finally { await env.provider.close(); await env.close(); }
    const reopened=await open(options);
    try {
        assert.equal((await reopened.provider.initialize({scope,compilation:reopened.compilation})).created,false);
        const repo=await reopened.provider.get({path:'/app/item'});
        assert.deepEqual((await repo.read({key:{kind:'primary',values:{id:'1'}}})).record.embedding,updated);
        const history=await reopened.db('dem_application').select('*');
        await reopened.db.raw('CREATE TABLE app_item_replacement (id INTEGER PRIMARY KEY, embedding BLOB)');
        await reopened.db.raw('INSERT INTO app_item_replacement SELECT * FROM app_item');
        await reopened.db.schema.dropTable('app_item');
        await reopened.db.schema.renameTable('app_item_replacement','app_item');
        const rows=await reopened.db('app_item').select('*').orderBy('id');
        await assert.rejects(reopened.provider.initialize({scope,compilation:reopened.compilation}),{code:'UNSUPPORTED'});
        assert.deepEqual(await reopened.db('app_item').select('*').orderBy('id'),rows);
        assert.deepEqual(await reopened.db('dem_application').select('*'),history);
    } finally { await reopened.provider.close(); await reopened.close(); }
});

test('enum alternatives are enforced by named SQL checks including direct writes and nullable values',async()=>{
    const schema={$format:2,$namespace:'/app/',item:{attributes:[
        {name:'id',type:{name:'identity'},generation:true},
        {name:'state',type:{name:'enum',params:{values:['open',"owner's"]}}},
        {name:'optional_state',type:{name:'enum',params:{values:['open',"owner's"]}},nullable:true},
    ]}};
    const env=await open({schema});
    try {
        const repo=await env.provider.get({path:'/app/item'});
        const accepted=(await repo.create({record:{state:"owner's",optional_state:null}})).record;
        assert.deepEqual(accepted,{id:'1',state:"owner's",optional_state:null});
        await env.db('app_item').insert({state:'open',optional_state:'open'});
        await assert.rejects(env.db('app_item').insert({state:'invalid',optional_state:null}));
        await assert.rejects(env.db('app_item').where({id:accepted.id}).update({state:'invalid'}));
        await assert.rejects(repo.create({record:{state:'invalid'}}),{code:'INVALID_INPUT'});
        const before=(await repo.list({selection:{}})).records;
        await assert.rejects(env.db.transaction(async (/** @type {any} */ trx)=>{
            await trx('app_item').insert({state:'open'});
            await trx('app_item').insert({state:'invalid'});
        }));
        assert.deepEqual((await repo.list({selection:{}})).records,before);
        await env.db.raw('PRAGMA ignore_check_constraints = ON');
        await assert.rejects(repo.create({record:{state:'open'}}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
        await env.db.raw('PRAGMA ignore_check_constraints = OFF');

        await env.db.schema.createTable('app_item_replacement',/** @param {any} table */ table=>{
            table.increments('id');
            table.text('state').notNullable();
            table.text('optional_state').nullable();
        });
        await env.db.schema.dropTable('app_item');
        await env.db.schema.renameTable('app_item_replacement','app_item');
        await assert.rejects(env.provider.get({path:'/app/item'}),{name:'DemRepositoryError',code:'UNSUPPORTED'});
    } finally {await env.close();}
});

for (const client of ['sqlite3','better-sqlite3']) test(`${client} core DEM values round-trip with exact selection semantics`,async()=>{
    const env=await open({schema:valueSchema,map:valueMap,client});
    try { await exercise({provider:env.provider,assert}); } finally { await env.close(); }
});

for (const client of ['sqlite3','better-sqlite3']) test(`${client} requires a single connection`,async()=>{
    const env=await open({schema:valueSchema,map:valueMap,client});
    const c=new Container({namespaces:[{prefix:'TeqFw_Dem_RDb_',target:new URL('../src',import.meta.url).pathname,defaultExt:'.mjs'}]});
    const connection=await c.get('TeqFw_Dem_RDb_Connection$');
    try {
        await connection.init({client,connection:{filename:':memory:'},useNullAsDefault:true,pool:{min:1,max:2}});
        await assert.rejects(env.adapter.open({model:env.model,connection,runtime:env.runtime}),{code:'UNSUPPORTED'});
    } finally { await connection.disconnect(); await env.close(); }
});


test('SQLite identity boundary is exact and exhaustion leaves contents unchanged',async()=>{
    const env=await open({schema:{$format:2,$namespace:'/app/',item:{attributes:[{name:'id',type:{name:'identity'},generation:true}]}}});
    try {
        const repo=await env.provider.get({path:'/app/item'});
        const record={id:'9223372036854775807'};
        assert.deepEqual(await repo.create({record}),{record});
        assert.deepEqual(await repo.read({key:{kind:'primary',values:record}}),{record});
        await assert.rejects(repo.create({record:{id:'9223372036854775808'}}),{code:'UNSUPPORTED'});
        await assert.rejects(repo.create({record:{}}),{code:'STORAGE'});
        assert.deepEqual(await repo.list({selection:{}}),{records:[record]});
    } finally {await env.close();}
});


test('atomic batches commit all commands or leave the original state intact',async()=>{
    const env=await open({schema:atomicSchema});
    try {await exerciseAtomic({provider:env.provider,assert});} finally {await env.close();}
});
