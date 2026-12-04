# SQLite quick start

Create a Node.js 22+ host and install the packages and preferred SQLite driver:

```sh
mkdir dem-example && cd dem-example
npm init -y
npm install @teqfw/dem @teqfw/dem-rdb@^2.3.0 @teqfw/di better-sqlite3
```

To use the alternative SQLite driver, install `sqlite3` in place of
`better-sqlite3` and set `client: 'sqlite3'` in the example. Both clients use
the SQLite dialect and require `pool.max` to be 1.

Save this as `main.mjs`, then run `node main.mjs`. It prints `Ada`. The example
uses direct connection options and an in-memory database; CFG and DEM history are
optional for this simple explicit `createSchema()` path.

```js
import Container from '@teqfw/di';
import {resolve} from 'node:path';

const container = new Container({namespaces: [
    {prefix: 'TeqFw_Dem_', target: resolve('node_modules/@teqfw/dem/src'), defaultExt: '.mjs'},
    {prefix: 'TeqFw_Dem_RDb_', target: resolve('node_modules/@teqfw/dem-rdb/src'), defaultExt: '.mjs'},
]});
(await container.get('TeqFw_Dem_Registry$')).finalize();
const compiler = await container.get('TeqFw_Dem_Compile$');
const {model} = await compiler.exec({schemas: [{
    packageName: '@example/app', filename: 'schema.json',
    document: {$format: 2, $namespace: '/app/', user: {attributes: [
        {name: 'id', type: {name: 'identity'}, generation: true},
        {name: 'name', type: {name: 'text'}},
    ]}},
}]});
const connection = await container.get('TeqFw_Dem_RDb_Connection$');
await connection.init({client: 'better-sqlite3', connection: {filename: ':memory:'},
    useNullAsDefault: true, pool: {min: 1, max: 1}});
let backend;
try {
    const adapter = await container.get('TeqFw_Dem_RDb_Adapter$');
    backend = await adapter.open({model, connection});
    await backend.createSchema();
    const users = await backend.get({path: '/app/user'});
    const {record} = await users.create({record: {name: 'Ada'}});
    const result = await users.read({key: {kind: 'primary', values: {id: record.id}}});
    console.log(result.record.name);
} finally {
    if (backend) await backend.close();
    await connection.disconnect();
}
```

For persisted scopes with model history, use `initialize({scope, compilation})`
and include DEM's infrastructure descriptor; see [integration](integration.md).
