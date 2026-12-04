// @ts-check
/**
 * @namespace TeqFw_Dem_RDb_Adapter
 * @description Relational adapter for compiled DEM models.
 */
export default class Adapter {
    /**
     * @param {object} deps
     * @param {any} deps.normalize
     * @param {any} deps.selection
     * @param {any} deps.errors
     * @param {any} deps.codec
     * @param {any} deps.evaluate
     * @param {any} deps.batch
     */
    constructor({normalize, selection, errors, codec, evaluate, batch}) {
        const historyAccess = Symbol('historyAccess');
        /**
         * @param {any} code
         * @param {string} message
         * @param {any} [details]
         * @returns {never}
         */
        const fail = (code, message, details) => {
            const error=errors.create({code,message});
            if (details) error.details=details;
            throw error;
        };
        /**
         * @param {any} arg
         * @param {Array<string>} fields
         */
        const shape = (arg, fields) => {
            if (!arg || typeof arg !== 'object' || Array.isArray(arg) || Object.keys(arg).some(k => !fields.includes(k)) || fields.some(k => !Object.hasOwn(arg, k))) fail('INVALID_INPUT', 'Invalid parameters.');
        };
        /**
         * @param {string} path
         * @returns {string}
         */
        const table = path => path.slice(1).replaceAll('/', '_');
        /** @param {string} path @param {string} attribute @returns {string} */
        const enumConstraint = (path,attribute) => `${table(path)}_e_${attribute}`;
        /** @param {string} sql @returns {Array<string>} */
        const sqliteTokens = sql => (sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w$\u0080-\uffff]+|[^\s]/gu) ?? [])
            .filter(token => !token.startsWith('--') && !token.startsWith('/*'));
        /** @param {Array<string>} tokens @returns {Array<Array<string>>} */
        const sqliteTableClauses = tokens => {
            /** @type {Array<Array<string>>} */ const clauses = [[]];
            let depth = 1;
            for (const token of tokens.slice(tokens.indexOf('(') + 1)) {
                if (token === '(') depth++;
                if (token === ')' && --depth === 0) break;
                if (token === ',' && depth === 1) clauses.push([]);
                else {
                    const current = clauses.at(-1);
                    if (!current) throw new Error('SQLite table clause grouping is unbalanced.');
                    current.push(token);
                }
            }
            return clauses;
        };
        /**
         * @param {any} error
         */
        const mapError = error => {
            if (error?.name === 'DemRepositoryError') throw error;
            const message = String(error?.message ?? '');
            if (error?.code === 'ER_DUP_ENTRY') fail('CONFLICT', 'Unique constraint failed.');
            if (['ER_NO_REFERENCED_ROW_2','ER_ROW_IS_REFERENCED_2'].includes(error?.code)) fail('RELATION', 'Relation constraint failed.');
            if (error?.code === '23505' || /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(message)) fail('CONFLICT', 'Unique constraint failed.');
            if (['23503','23001'].includes(error?.code) || /FOREIGN KEY constraint failed/i.test(message)) fail('RELATION', 'Relation constraint failed.');
            fail('STORAGE', 'Relational storage operation failed.');
        };
        /**
         * @param {TeqFw_Dem_Entity} entity
         * @param {string} dialect
         * @param {string} path
         */
        const supported = (entity,dialect,path) => {
            if (dialect==='mysql2' && Object.values(entity.relations).some(relation=>relation.target.path===path && relation.onUpdate==='cascade'))
                fail('UNSUPPORTED','MariaDB does not support self-referential ON UPDATE CASCADE.');
            for (const a of entity.attributes) {
                const n = a.type.name;
                if (!['identity','ref','integer','boolean','string','text','uuid','enum','date','datetime','decimal','binary','json','teqfw.dem_rdb.vector'].includes(n)) fail('UNSUPPORTED', 'Unsupported logical type: ' + n);
                if (['identity','ref'].includes(n) && (!a.type.profile || a.type.profile.type !== 'int' || !['small','regular','large'].includes(a.type.profile.capacity)))
                    fail('UNSUPPORTED', 'Identity and ref attributes require an integer profile.');
                if (a.generation && !(n === 'identity' && entity.primaryKey?.length === 1)) fail('UNSUPPORTED', 'Unsupported generation.');
                if (n==='teqfw.dem_rdb.vector') codec.type({attribute:a,dialect,indexed:codec.indexed(entity,a.name)});
            }
        };
        /**
         * @param {any} trx
         * @returns {Promise<void>}
         */
        const ensureForeignKeys = async trx => {
            const rows = await trx.raw('PRAGMA foreign_keys');
            if (Number(rows?.[0]?.foreign_keys) !== 1) fail('UNSUPPORTED', 'SQLite foreign key enforcement is disabled.');
            const deferred = await trx.raw('PRAGMA defer_foreign_keys');
            if (Number(deferred?.[0]?.defer_foreign_keys) !== 0) fail('UNSUPPORTED', 'SQLite foreign key enforcement is deferred.');
        };
        /** @param {any} trx @returns {Promise<void>} */
        const ensureEnumChecks = async trx => {
            const rows=await trx.raw('PRAGMA ignore_check_constraints');
            if (Number(rows?.[0]?.ignore_check_constraints)!==0) fail('UNSUPPORTED','SQLite CHECK constraint enforcement is disabled.');
        };
        /** @param {any} trx @returns {Promise<void>} */
        const ensureMariaEnumChecks = async trx => {
            let rows;
            try { [rows]=await trx.raw('SELECT @@check_constraint_checks AS enabled'); }
            catch { fail('UNSUPPORTED','MariaDB CHECK constraint enforcement is unavailable.'); }
            if (Number(rows?.[0]?.enabled)!==1) fail('UNSUPPORTED','MariaDB CHECK constraint enforcement is disabled.');
        };
        /** @param {string} value @returns {string} */
        const mariaLiteral = value => `'${value.replaceAll('\\','\\\\').replaceAll('\0','\\0').replaceAll('\n','\\n').replaceAll('\r','\\r').replaceAll('\x1a','\\Z').replaceAll("'","\\'")}'`;
        /**
         * @param {TeqFw_Dem_Entity} entity
         * @param {any} row
         * @param {any} [normalizer]
         * @param {string} [dialect]
         * @returns {any}
         */
        const fromDb = (entity,row,normalizer=normalize,dialect='sqlite3') => codec.decode(entity,row && !Object.hasOwn(row,'__proto__') && Object.hasOwn(row,'$dem_proto') ? Object.fromEntries([...Object.entries(row),['__proto__',row.$dem_proto]]) : row,normalizer,dialect);
        /**
         * @param {TeqFw_Dem_Entity} entity
         * @param {any} record
         * @param {boolean} pg
         * @param {boolean} mysql
         * @returns {any}
         */
        const toDb = (entity,record,pg,mysql) => codec.encode({entity,record,dialect:pg ? 'pg' : mysql ? 'mysql2' : 'sqlite3'});
        /** @param {any} relation @param {TeqFw_Dem_RDb_ForeignActionEvent} event @returns {string} */
        const expectedForeignAction = (relation,event) => relation[event] === 'cascade' ? 'CASCADE' : 'DEFAULT';
        /** @param {string} action @returns {string} */
        const normalizedForeignAction = action => ['NO ACTION','RESTRICT'].includes(action) ? 'DEFAULT' : action;
        /**
         * @param {TeqFw_Dem_Entity} entity
         * @param {any} connection
         * @returns {Array<any>}
         */
        const projection = function (entity,connection) {
            return entity.attributes.map(a=>{
                const alias=a.name==='__proto__' ? '$dem_proto' : a.name;
                if (codec.numeric(a) || a.type.name==='decimal' && !['text','longblob','varbinary(512)'].includes(codec.type({attribute:a,dialect:connection.client.config.client === 'better-sqlite3' ? 'sqlite3' : connection.client.config.client,indexed:codec.indexed(entity,a.name)})))
                    return connection.raw('CAST(?? AS '+(connection.client.config.client==='mysql2' ? 'CHAR' : 'TEXT')+') AS ??',[a.name,alias]);
                return alias!==a.name ? connection.raw('?? AS ??',[a.name,alias]) : a.name;
            });
        };
        /**
         * @param {object} deps
         * @param {any} deps.knex
         * @param {string} deps.path
         * @param {TeqFw_Dem_Entity} deps.entity
         * @returns {Promise<void>}
         */
        const validateMariadb = async function ({knex, path, entity}) {
            const name = table(path);
            const [tables] = /** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw('SELECT ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [name]));
            if (tables.length !== 1 || tables[0].engine !== 'InnoDB') fail('UNSUPPORTED','MariaDB table must use InnoDB.');
            const [columns] = /** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw('SELECT COLUMN_NAME AS name, DATA_TYPE AS type, COLUMN_TYPE AS column_type, EXTRA AS extra, CHARACTER_MAXIMUM_LENGTH AS width, NUMERIC_PRECISION AS numeric_precision, NUMERIC_SCALE AS numeric_scale, IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [name]));
            if (columns.length !== entity.attributes.length) fail('UNSUPPORTED','Database table does not match the effective model.');
            for (const attribute of entity.attributes) {
                const column = columns.find(c=>c.name===attribute.name);
                const expected = codec.type({attribute, dialect:'mysql2', indexed:codec.indexed(entity,attribute.name)});
                const type = expected.startsWith('decimal(') ? 'decimal' : expected.split(/[ (]/)[0];
                const decimal = /^decimal\((\d+),(\d+)\)$/.exec(expected);
                if (decimal && (Number(column?.numeric_precision)!==Number(decimal[1]) || Number(column?.numeric_scale)!==Number(decimal[2]))) fail('UNSUPPORTED','Database decimal precision does not match the model.');
                const generated = attribute.type.name === 'identity' && (/** @type {any} */ (attribute.type.profile)).type === 'int' && attribute.generation;
                if (!column || column.type !== (type==='integer' ? 'int' : type) || (expected==='varbinary(512)' && Number(column.width)!==512) || (/unsigned/i.test(column.column_type) !== expected.includes('unsigned')) || (column.extra.includes('auto_increment') !== Boolean(generated)) || (column.nullable === 'YES') !== attribute.nullable)
                    fail('UNSUPPORTED','Database column does not match the effective model.');
            }
            const [indexes] = /** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw('SELECT INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name, SEQ_IN_INDEX AS position, SUB_PART AS prefix_length FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY INDEX_NAME, SEQ_IN_INDEX', [name]));
            const primary = indexes.filter(i=>i.name==='PRIMARY').map(i=>i.column_name);
            if (JSON.stringify(primary) !== JSON.stringify(entity.primaryKey ?? [])) fail('UNSUPPORTED','Database primary key does not match the model.');
            const actualUnique = [];
            for (const indexName of new Set(indexes.filter(i=>Number(i.non_unique)===0 && i.name!=='PRIMARY').map(i=>i.name))) {
                const members = indexes.filter(i=>i.name===indexName);
                if (members.some(i=>i.prefix_length !== null || !i.column_name)) fail('UNSUPPORTED','Partial or expression unique indexes are unsupported.');
                actualUnique.push(JSON.stringify(members.map(i=>i.column_name)));
            }
            const expectedUnique = Object.values(entity.uniqueKeys).map(v=>JSON.stringify(v)).sort();
            if (JSON.stringify(actualUnique.sort()) !== JSON.stringify(expectedUnique)) fail('UNSUPPORTED','Database uniqueness does not match the effective model.');
            const [relations] = /** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw(`SELECT k.CONSTRAINT_NAME AS name,k.ORDINAL_POSITION AS position,k.COLUMN_NAME AS local_name,
                k.REFERENCED_TABLE_NAME AS target_table,k.REFERENCED_COLUMN_NAME AS target_name,k.REFERENCED_TABLE_SCHEMA AS target_schema,
                r.UPDATE_RULE AS on_update,r.DELETE_RULE AS on_delete,DATABASE() AS active_schema
                FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
                ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME
                WHERE k.TABLE_SCHEMA=DATABASE() AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME,k.ORDINAL_POSITION`, [name]));
            const actualRelations = [];
            for (const relationName of new Set(relations.map(r=>r.name))) {
                const group = relations.filter(r=>r.name===relationName);
                if (group.some(r=>r.target_schema !== r.active_schema)) fail('UNSUPPORTED','Foreign keys must target the active database schema.');
                actualRelations.push(JSON.stringify([group[0].target_table,group.map(r=>r.local_name),group.map(r=>r.target_name),normalizedForeignAction(group[0].on_update),normalizedForeignAction(group[0].on_delete)]));
            }
            const expectedRelations = Object.values(entity.relations).map(r=>JSON.stringify([table(r.target.path),r.attributes,r.target.attributes,expectedForeignAction(r,'onUpdate'),expectedForeignAction(r,'onDelete')])).sort();
            if (JSON.stringify(actualRelations.sort()) !== JSON.stringify(expectedRelations)) fail('UNSUPPORTED','Database relations do not match the effective model.');
            const enumAttributes=entity.attributes.filter(attribute=>attribute.type.name==='enum');
            const [checks]=/** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw(`SELECT CONSTRAINT_NAME AS name,CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME=? AND LEVEL='Table'`,[name]));
            if (checks.length!==enumAttributes.length) fail('UNSUPPORTED','Database enum checks do not match the effective model.');
            for (const attribute of enumAttributes) {
                const check=checks.find(item=>item.name===enumConstraint(path,attribute.name));
                const expected=`\`${attribute.name.replaceAll('`','``')}\` IN (${/** @type {any} */ (attribute.type.params).values.map(mariaLiteral).join(',')})`;
                /** @param {string} value @returns {string} */
                const normalize=value=>String(value).toLowerCase().replaceAll(/\s+/g,'');
                if (!check || normalize(check.clause)!==normalize(expected)) fail('UNSUPPORTED','Database enum check does not match the declared alternatives.');
            }
        };
        /**
         * @param {object} deps
         * @param {any} deps.knex
         * @param {string} deps.path
         * @param {TeqFw_Dem_Entity} deps.entity
         * @returns {Promise<void>}
         */
        const validatePostgresql = async function ({knex, path, entity}) {
            const columns = /** @type {TeqFw_Dem_RDb_RawRow[]} */ ((await knex.raw(`SELECT a.attname AS name, quote_ident(a.attname) AS quoted_name, format_type(a.atttypid,a.atttypmod) AS type,
                a.attnotnull AS required, COALESCE(array_position(p.conkey,a.attnum),0) AS pk,
                coll.collname AS collation, n.nspname AS schema, a.attidentity AS identity_mode,
                pg_get_serial_sequence(format('%I.%I',n.nspname,c.relname),a.attname) AS identity_sequence
                FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                LEFT JOIN pg_constraint p ON p.conrelid=c.oid AND p.contype='p'
                LEFT JOIN pg_collation coll ON coll.oid=a.attcollation
                WHERE n.nspname=current_schema() AND c.relname=? AND c.relkind='r'`, [table(path)])).rows);
            const primary = columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name);
            if (columns.length !== entity.attributes.length || JSON.stringify(primary) !== JSON.stringify(entity.primaryKey ?? [])) fail('UNSUPPORTED','Database table does not match the effective model.');
            for (const attribute of entity.attributes) {
                const column = columns.find(c=>c.name===attribute.name);
                const type = codec.type({attribute,dialect:'pg',indexed:codec.indexed(entity,attribute.name)});
                const generated = attribute.type.name === 'identity' && (/** @type {any} */ (attribute.type.profile)).type === 'int' && attribute.generation;
                if (!column || column.type !== type || Boolean(column.required) === Boolean(attribute.nullable) || (type === 'text' && column.collation !== 'C') || (column.identity_mode === 'd') !== Boolean(generated) || Boolean(column.identity_sequence) !== Boolean(generated)) fail('UNSUPPORTED','Database column does not match the effective model.');
            }
            const enumAttributes=entity.attributes.filter(attribute=>attribute.type.name==='enum');
            const checks=/** @type {TeqFw_Dem_RDb_RawRow[]} */ ((await knex.raw(`SELECT c.conname AS name,c.convalidated AS validated,pg_get_constraintdef(c.oid) AS definition
                FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=rel.relnamespace
                WHERE ns.nspname=current_schema() AND rel.relname=? AND c.contype='c'`,[table(path)])).rows);
            {
                const expectedNames=enumAttributes.map(attribute=>enumConstraint(path,attribute.name));
                const unexpected=checks.find(check=>!expectedNames.includes(check.name));
                const missing=enumAttributes.find(attribute=>!checks.some(check=>check.name===enumConstraint(path,attribute.name)));
                if (unexpected || missing || checks.length!==enumAttributes.length) {
                    const attribute=unexpected ? undefined : missing;
                    fail('UNSUPPORTED','Database enum checks do not match the effective model.',{
                        stage:'compatibility',entityPath:path,table:table(path),reason:unexpected?'unexpected_check':'missing_check',
                        ...(unexpected ? {constraint:unexpected.name} : attribute ? {column:attribute.name,constraint:enumConstraint(path,attribute.name)} : {}),
                        expectedCount:enumAttributes.length,actualCount:checks.length,
                    });
                }
            }
            for (const attribute of enumAttributes) {
                const name=enumConstraint(path,attribute.name);
                const check=checks.find(item=>item.name===name);
                const column=columns.find(item=>item.name===attribute.name);
                const values=(/** @type {string[]} */ ((/** @type {any} */ (attribute.type.params)).values)).map(value=>`'${value.replaceAll("'","''")}'::text`).join(', ');
                if (!column) fail('UNSUPPORTED','Database enum column does not match the effective model.');
                const expected=`CHECK ((${column.quoted_name} = ANY (ARRAY[${values}])))`;
                const details={stage:'compatibility',entityPath:path,table:table(path),column:attribute.name,constraint:name};
                if (!check) fail('UNSUPPORTED','Database enum check is missing.',{...details,reason:'missing_check'});
                if (!check.validated) fail('UNSUPPORTED','Database enum check is not validated.',{...details,reason:'unvalidated_check'});
                if (check.definition!==expected) fail('UNSUPPORTED','Database enum check does not match the declared alternatives.',{...details,reason:'definition_mismatch'});
            }
            const extraIndexes = /** @type {TeqFw_Dem_RDb_RawRow[]} */ ((await knex.raw(`SELECT i.indexrelid FROM pg_index i
                JOIN pg_class rel ON rel.oid=i.indrelid JOIN pg_namespace ns ON ns.oid=rel.relnamespace
                WHERE ns.nspname=current_schema() AND rel.relname=? AND i.indisunique
                AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid=i.indexrelid AND c.contype IN ('p','u'))`,[table(path)])).rows);
            if (extraIndexes.length) fail('UNSUPPORTED','Standalone unique indexes are unsupported.');
            const constraints = /** @type {TeqFw_Dem_RDb_RawRow[]} */ ((await knex.raw(`SELECT c.contype, c.confupdtype, c.confdeltype, c.confmatchtype, c.convalidated, c.condeferrable, c.condeferred, target.relname AS target, target_ns.nspname AS target_schema,
                ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.ord) AS local_columns,
                ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY k.ord) AS target_columns
                FROM pg_constraint c JOIN pg_class rel ON rel.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=rel.relnamespace
                LEFT JOIN pg_class target ON target.oid=c.confrelid LEFT JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
                WHERE ns.nspname=current_schema() AND rel.relname=? AND c.contype IN ('u','f')`,[table(path)])).rows);
            const unique = constraints.filter(c=>c.contype==='u').map(c=>JSON.stringify(c.local_columns)).sort();
            const expectedUnique = Object.values(entity.uniqueKeys).map(v=>JSON.stringify(v)).sort();
            if (JSON.stringify(unique)!==JSON.stringify(expectedUnique)) fail('UNSUPPORTED','Database uniqueness does not match the effective model.');
            const foreign = constraints.filter(c=>c.contype==='f');
            /** @param {string} code @returns {string} */
            const pgAction = code => code==='a' || code==='r' ? 'DEFAULT' : code==='c' ? 'CASCADE' : code;
            if (foreign.some(c=>c.confmatchtype!=='s' || !c.convalidated))
                fail('UNSUPPORTED','PostgreSQL foreign keys must use MATCH SIMPLE and be validated.');
            if (foreign.some(c=>c.target_schema !== columns[0]?.schema)) fail('UNSUPPORTED','Foreign keys must target the active database schema.');
            const actual = foreign.map(c=>JSON.stringify([c.target,c.local_columns,c.target_columns,pgAction(c.confupdtype),pgAction(c.confdeltype),c.condeferrable,c.condeferred])).sort();
            const expected = Object.values(entity.relations).map(r=>JSON.stringify([table(r.target.path),r.attributes,r.target.attributes,expectedForeignAction(r,'onUpdate'),expectedForeignAction(r,'onDelete'),false,false])).sort();
            if (JSON.stringify(actual)!==JSON.stringify(expected)) fail('UNSUPPORTED','Database relations do not match the effective model.');
        };
        /**
         * @param {any} options
         * @returns {Promise<any>}
         */
        this.open = async function (options) {
            if (!options || typeof options !== 'object' || Array.isArray(options)
                || Object.keys(options).some(key => !['model','connection','runtime'].includes(key))
                || !Object.hasOwn(options, 'model') || !Object.hasOwn(options, 'connection')) fail('INVALID_INPUT','A model and DEM-RDB Connection are required.');
            /** @type {TeqFw_Dem_Model} */
            const model=options.model;
            /** @type {{getClient: () => any}} */
            const connection=options.connection;
            const runtime=options.runtime;
            const historyManaged = Boolean(model?.entities?.['/dem/snapshot'] || model?.entities?.['/dem/application']);
            if (typeof connection?.getClient !== 'function') fail('INVALID_INPUT','A ready DEM-RDB Connection is required.');
            const knex = connection.getClient();
            if (!model?.entities) fail('INVALID_INPUT','A compiled DEM model is required.');
            /** @param {any} value @returns {string} */
            const canonical=value=>JSON.stringify(value,(_key,item)=>item && typeof item==='object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
            const hasExtensions=Object.values(model.entities).some(entity=>entity.attributes.some(attribute=>attribute.type.name.includes('.')));
            const hasVectors=Object.values(model.entities).some(entity=>entity.attributes.some(attribute=>attribute.type.name==='teqfw.dem_rdb.vector'));
            const hasEnums=Object.values(model.entities).some(entity=>entity.attributes.some(attribute=>attribute.type.name==='enum'));
            if (runtime && canonical(runtime.model)!==canonical(model)) fail('INVALID_INPUT','The DEM Runtime is bound to a different Effective DEM.');
            if (runtime && (!runtime.normalize || typeof runtime.normalize.value!=='function' || typeof runtime.normalize.record!=='function' || typeof runtime.normalize.key!=='function'
                || typeof runtime.selection?.create!=='function' || typeof runtime.select?.exec!=='function'
                || typeof runtime.batch?.validate!=='function' || typeof runtime.batch?.plan!=='function')) fail('UNSUPPORTED','The DEM Runtime is missing required repository operations.');
            if (hasExtensions && !runtime) fail('UNSUPPORTED','A model-bound DEM Runtime is required for extension types.');
            for (const entity of Object.values(model.entities)) for (const attribute of entity.attributes) {
                if (attribute.type.name==='idb.CryptoKey') fail('UNSUPPORTED','idb.CryptoKey has no faithful SQL persistence representation.');
                if (attribute.type.name.includes('.') && attribute.type.name!=='teqfw.dem_rdb.vector') fail('UNSUPPORTED','Unsupported relational extension type: '+attribute.type.name);
            }
            const norm=runtime?.normalize ?? normalize;
            const selectionOps=runtime?.selection ?? selection;
            const selectOps=runtime?.select ?? evaluate;
            const batchOps=runtime?.batch ?? {
                validate:/** @param {{operations:TeqFw_Dem_BatchOperation[]}} input */ input=>batch.validate({model,operations:input.operations}),
                plan:/** @param {any} params */ params=>batch.plan({model,...params,normalize:norm,selection:selectionOps,select:selectOps}),
            };
            if (!model?.entities || typeof knex !== 'function' || !['sqlite3','better-sqlite3','pg','mysql2'].includes(knex.client.config.client)) fail('UNSUPPORTED', 'A compiled model and supported Knex connection are required.');
            const adapter=this;
            let closed=false;
            let initialized=!historyManaged || options[historyAccess] === true;
            const pg = knex.client.config.client === 'pg';
            const mysql = knex.client.config.client === 'mysql2';
            const dialect=pg?'pg':mysql?'mysql2':'sqlite3';
            if (mysql && hasVectors) fail('UNSUPPORTED','DEM-RDB vectors are supported only by PostgreSQL and SQLite.');
            const deferredForeign = pg || mysql;
            const maxIdentifier = pg ? 63 : mysql ? 64 : 255;
            const tables = Object.keys(model.entities).map(table);
            if (new Set(tables).size !== tables.length) fail('UNSUPPORTED', 'DEM paths map to duplicate relational table names.');
            if (tables.some(name => Buffer.byteLength(name) > maxIdentifier)
                || Object.values(model.entities).some(entity => entity.attributes.some(a => Buffer.byteLength(a.name) > maxIdentifier))) fail('UNSUPPORTED', 'Relational identifier exceeds supported limits.');
            for (const [path,entity] of Object.entries(model.entities)) {
                const names=[...Object.keys(entity.uniqueKeys).map(name=>`${table(path)}_u_${name}`),...Object.keys(entity.indexes).map(name=>`${table(path)}_i_${name}`),...Object.values(entity.relations).map((_,index)=>`${table(path)}_f_${index}`),...entity.attributes.filter(attribute=>attribute.type.name==='enum').map(attribute=>enumConstraint(path,attribute.name))];
                if (names.some(name=>Buffer.byteLength(name)>maxIdentifier)) fail('UNSUPPORTED','Generated relational constraint name exceeds supported limits.');
            }
            if (!deferredForeign && knex.client.config.pool?.max !== 1) fail('UNSUPPORTED', 'SQLite requires a single connection pool.');
            for (const [path,entity] of Object.entries(model.entities)) {
                supported(entity,dialect,path);
                if (mysql) for (const key of [entity.primaryKey, ...Object.values(entity.uniqueKeys), ...Object.values(entity.indexes).map(index => index.attributes)]) {
                    if (key && key.reduce((sum, name) => { const a = entity.attributes.find(item => item.name === name); return sum + (codec.type({attribute:a,dialect:'mysql2',indexed:true}) === 'integer' ? 4 : codec.numeric(a) ? 8 : 512); }, 0) > 3072) fail('UNSUPPORTED', 'MariaDB index exceeds supported width.');
                }
            }
            try {
                if (!deferredForeign) {
                    await knex.raw('PRAGMA foreign_keys = ON');
                    if (hasEnums) await ensureEnumChecks(knex);
                }
                else if (mysql) {
                    const [rows] = await knex.raw('SELECT @@innodb_page_size AS page_size, @@sql_mode AS sql_mode, @@foreign_key_checks AS foreign_keys');
                    if (Number(rows[0].page_size) !== 16384 || !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(String(rows[0].sql_mode)) || Number(rows[0].foreign_keys) !== 1) fail('UNSUPPORTED', 'MariaDB requires strict mode, foreign keys and 16 KiB InnoDB pages.');
                    if (hasEnums) await ensureMariaEnumChecks(knex);
                }
                else {
                    if ((await knex.raw("SHOW server_encoding")).rows[0].server_encoding !== 'UTF8') fail('UNSUPPORTED', 'PostgreSQL requires UTF8 encoding.');
                    if (hasVectors) {
                        const available=(await knex.raw("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector') AND to_regtype('vector') IS NOT NULL AS available")).rows[0]?.available;
                        if (!available) fail('UNSUPPORTED','PostgreSQL vector extension is not installed or visible in this database scope.');
                    }
                }
            } catch (e) { mapError(e); }
            /**
             * @param {any} params
         * @returns {Promise<any>}
             */
            const getRepository = async function (params) {
                if (closed) fail('STORAGE','Provider is closed.');
                shape(params, ['path']);
                const {path} = params;
                if (typeof path !== 'string' || !/^\/(?:[a-z0-9_]+)(?:\/[a-z0-9_]+)*$/.test(path)) fail('INVALID_INPUT', 'Expected a canonical entity path.');
                const entity = model.entities[path];
                if (!entity) fail('NOT_FOUND', 'Entity not found.');
                try {
                    if (pg) await validatePostgresql({knex, path, entity});
                    else if (mysql) await validateMariadb({knex, path, entity});
                    else {
                    const columns = /** @type {TeqFw_Dem_RDb_RawRow[]} */ (await knex.raw('SELECT name, type, "notnull" AS required, pk FROM pragma_table_info(?)', [table(path)]));
                    const primary = columns.filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => column.name);
                    if (columns.length !== entity.attributes.length || JSON.stringify(primary) !== JSON.stringify(entity.primaryKey ?? []))
                        fail('UNSUPPORTED', 'Database table does not match the effective model.');
                    for (const attribute of entity.attributes) {
                        const column = columns.find(value => value.name === attribute.name);
                        const type = codec.type({attribute,dialect:'sqlite3',indexed:codec.indexed(entity,attribute.name)}).toUpperCase();
                        if (!column || column.type.toUpperCase() !== type || (attribute.nullable ? Boolean(column.required || column.pk) : !column.required && !column.pk))
                            fail('UNSUPPORTED', 'Database column does not match the effective model.');
                    }
                    const actualIndexes = /** @type {TeqFw_Dem_RDb_RawRow[]} */ (await knex.raw('SELECT name, "unique" AS is_unique, origin, partial FROM pragma_index_list(?)', [table(path)]));
                    const actualUnique = [];
                    for (const index of actualIndexes) {
                        if (!index.is_unique || index.origin === 'pk') continue;
                        if (index.partial) fail('UNSUPPORTED', 'Partial unique indexes are unsupported.');
                        const keys = /** @type {TeqFw_Dem_RDb_RawRow[]} */ (await knex.raw('SELECT name, coll, "key" AS is_key FROM pragma_index_xinfo(?) ORDER BY seqno', [index.name]));
                        const members = keys.filter(key => key.is_key);
                        if (members.some(key => !key.name || key.coll !== 'BINARY')) fail('UNSUPPORTED', 'Unsupported unique index collation.');
                        actualUnique.push(JSON.stringify(members.map(key => key.name)));
                    }
                    const expectedUnique = Object.values(entity.uniqueKeys).map(key => JSON.stringify(key)).sort();
                    if (JSON.stringify(actualUnique.sort()) !== JSON.stringify(expectedUnique))
                        fail('UNSUPPORTED', 'Database uniqueness does not match the effective model.');
                    const enumAttributes=entity.attributes.filter(attribute=>attribute.type.name==='enum');
                    const tableDefinition=await knex('sqlite_master').select('sql').where({type:'table',name:table(path)}).first();
                    const tokens=sqliteTokens(String(tableDefinition?.sql ?? ''));
                    const keywords=tokens.map(token=>token.toLowerCase());
                    if (keywords.filter(token=>token==='check').length!==enumAttributes.length) fail('UNSUPPORTED','Database enum checks do not match the effective model.');
                    const clauses=enumAttributes.length ? sqliteTableClauses(keywords) : [];
                    for (const attribute of enumAttributes) {
                        const name=enumConstraint(path,attribute.name);
                        const column=clauses.find(([identifier])=>[attribute.name,`"${attribute.name}"`,`\`${attribute.name}\``,`[${attribute.name}]`,`'${attribute.name}'`].includes(identifier));
                        if (!column || column.some((token,index)=>token==='collate' && !['binary','"binary"','`binary`','[binary]',"'binary'"].includes(column[index+1])))
                            fail('UNSUPPORTED','SQLite enum columns require binary collation.');
                        const values=(/** @type {string[]} */ ((/** @type {any} */ (attribute.type.params)).values)).map(value=>`'${value.replaceAll("'","''")}'`).join(',');
                        const expected=sqliteTokens(`constraint ${name} check (\`${attribute.name}\` in (${values}))`);
                        if (!tokens.some((token,index)=>token==='constraint' && expected.every((part,offset)=>tokens[index+offset]===part)))
                            fail('UNSUPPORTED','Database enum check does not match the declared alternatives.');
                    }
                    if (Object.keys(entity.relations).length && keywords.some((token,index)=>token==='initially' && keywords[index+1]==='deferred'))
                        fail('UNSUPPORTED','SQLite foreign keys must be checked before the next command.');
                    const foreignKeys = /** @type {TeqFw_Dem_RDb_RawRow[]} */ (await knex.raw('SELECT id, seq, "table" AS target_table, "from" AS local_name, "to" AS target_name, on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq', [table(path)]));
                    const actualRelations = [];
                    for (const id of new Set(foreignKeys.map(key => key.id))) {
                        const group = foreignKeys.filter(key => key.id === id);
                        actualRelations.push(JSON.stringify([group[0].target_table, group.map(key => key.local_name), group.map(key => key.target_name),normalizedForeignAction(group[0].on_update),normalizedForeignAction(group[0].on_delete)]));
                    }
                    const expectedRelations = Object.values(entity.relations).map(relation => JSON.stringify([table(relation.target.path), relation.attributes, relation.target.attributes,expectedForeignAction(relation,'onUpdate'),expectedForeignAction(relation,'onDelete')])).sort();
                    if (JSON.stringify(actualRelations.sort()) !== JSON.stringify(expectedRelations))
                        fail('UNSUPPORTED', 'Database relations do not match the effective model.');
                    }
                } catch (error) { mapError(error); }
                /**
                 * @param {any} input
                 * @returns {any}
                 */
                const key = input => toDb(entity, norm.key({entity, key: input}).values, pg, mysql);
                /**
                 * @returns {any}
                 */
                const query = () => knex(table(path)).select(projection(entity,knex));
                /**
                 * @param {any} fn
                 * @returns {Promise<any>}
                 */
                const wrap = async fn => { try { if (closed) fail('STORAGE','Provider is closed.'); if (hasEnums && !deferredForeign) await ensureEnumChecks(knex); return await fn(); } catch (e) { mapError(e); } };
                return {
                        create: async (/** @type {any} */ params) => wrap(async () => {
                        shape(params, ['record']);
                        const logical = norm.record({entity,record:params.record,mode:'create'});
                        const value = toDb(entity,logical,pg,mysql);
                        return knex.transaction(async (/** @type {any} */ trx) => {
                            if (!deferredForeign) await ensureForeignKeys(trx);
                            if (mysql) { const [rows] = await trx.raw('SELECT @@foreign_key_checks AS enabled, @@sql_mode AS mode'); if (Number(rows[0].enabled) !== 1 || !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(String(rows[0].mode))) fail('UNSUPPORTED', 'MariaDB foreign keys and strict mode are required.'); }
                            if (mysql && hasEnums) await ensureMariaEnumChecks(trx);
                            const generated = entity.attributes.find(a => a.type.name === 'identity' && (/** @type {any} */ (a.type.profile)).type === 'int' && a.generation);
                            if (pg && generated)
                                await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [table(path)]);
                            if (mysql) {
                                await trx(table(path)).insert(value);
                                if (generated && !Object.hasOwn(value, generated.name)) {
                                    const [rows]=await trx.raw('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
                                    Object.defineProperty(value,generated.name,{value:rows[0].id,enumerable:true,writable:true,configurable:true});
                                }
                                return {record: fromDb(entity, value,norm,dialect)};
                            }
                            const rows = await trx(table(path)).insert(value).returning(projection(entity,trx));
                            if (pg && generated && Object.hasOwn(value, generated.name)) {
                                await trx.raw(`SELECT setval(pg_get_serial_sequence(?, ?), GREATEST(COALESCE((SELECT MAX(??) FROM ??), 1), COALESCE(pg_sequence_last_value(pg_get_serial_sequence(?, ?)), 1)), true)`,
                                    [table(path), generated.name, generated.name, table(path), table(path), generated.name]);
                            }
                            return {record: fromDb(entity, rows[0],norm,dialect)};
                        });
                    }),
                        read: async (/** @type {any} */ params) => wrap(async () => { shape(params, ['key']); return {record: fromDb(entity, await query().where(key(params.key)).first(),norm,dialect)}; }),
                        update: async (/** @type {any} */ params) => wrap(async () => {
                        shape(params, ['key', 'changes']);
                        const values = key(params.key), changes = toDb(entity, norm.record({entity, record:params.changes, mode:'update'}), pg, mysql);
                        return knex.transaction(async (/** @type {any} */ trx) => {
                            if (!deferredForeign) await ensureForeignKeys(trx);
                            if (mysql) { const [rows] = await trx.raw('SELECT @@foreign_key_checks AS enabled, @@sql_mode AS mode'); if (Number(rows[0].enabled) !== 1 || !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(String(rows[0].mode))) fail('UNSUPPORTED', 'MariaDB foreign keys and strict mode are required.'); }
                            if (mysql && hasEnums) await ensureMariaEnumChecks(trx);
                            if (mysql) {
                                const before = await trx(table(path)).select(projection(entity,trx)).where(values).forUpdate().first();
                                if (!before) return {record:null};
                                await trx(table(path)).where(values).update(changes);
                                const primary=Object.fromEntries((/** @type {string[]} */ (entity.primaryKey)).map(name=>[name,changes[name] ?? before[name]]));
                                const current=await trx(table(path)).select(projection(entity,trx)).where(primary).first();
                                return {record:fromDb(entity,current,norm,dialect)};
                            }
                            const rows = await trx(table(path)).where(values).update(changes).returning(projection(entity,trx));
                            if (!rows[0]) return {record:null};
                            const primary=Object.fromEntries((/** @type {string[]} */ (entity.primaryKey)).map(name=>[name,rows[0][name]]));
                            const current=await trx(table(path)).select(projection(entity,trx)).where(primary).first();
                            return {record: fromDb(entity,current,norm,dialect)};
                        });
                    }),
                    delete: async (/** @type {any} */ params) => wrap(async () => { shape(params, ['key']); const values = key(params.key); return knex.transaction(async (/** @type {any} */ trx) => { if (!deferredForeign) await ensureForeignKeys(trx);
                            if (mysql) { const [rows] = await trx.raw('SELECT @@foreign_key_checks AS enabled, @@sql_mode AS mode'); if (Number(rows[0].enabled) !== 1 || !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(String(rows[0].mode))) fail('UNSUPPORTED', 'MariaDB foreign keys and strict mode are required.'); } return {deleted: (await trx(table(path)).where(values).delete()) > 0}; }); }),
                    list: async (/** @type {any} */ params) => wrap(async () => {
                        shape(params, ['selection']);
                        const s = selectionOps.create({entity, selection:params.selection});
                        if (entity.attributes.some(a=>mysql && codec.type({attribute:a,dialect:'mysql2',indexed:codec.indexed(entity,a.name)})==='longblob' || ['decimal','datetime','binary','json','teqfw.dem_rdb.vector'].includes(a.type.name) || a.type.name==='integer' && ((/** @type {any} */ (a.type.params)).bits===64 || (/** @type {any} */ (a.type.params)).unsigned && (/** @type {any} */ (a.type.params)).bits===32)))
                            return selectOps.exec({entity,records:(/** @type {TeqFw_Dem_RDb_RawRow[]} */ (await query())).map(row=>fromDb(entity,row,norm,dialect)),selection:s});
                        /**
                         * @param {any} node
                         * @returns {any}
                         */
                        const expr = (/** @type {TeqFw_Dem_QueryExpression} */ node) => {
                            const op = node.operator, args = node.args;
                            if (typeof op !== 'string' || !Array.isArray(args)) fail('INVALID_INPUT','Invalid normalized selection expression.');
                            if (op === 'and' || op === 'or') { const parts = args.map(expr); return {sql:'(' + parts.map(p => p.sql).join(op === 'and' ? ' AND ' : ' OR ') + ')', bindings:parts.flatMap(p => p.bindings)}; }
                            if (op === 'not') { const p = expr(args[0]); return {sql:'(NOT ' + p.sql + ')', bindings:p.bindings}; }
                            const name = args[0]?.name;
                            if (typeof name !== 'string') fail('INVALID_INPUT','Invalid normalized selection attribute.');
                            if (op === 'isNull' || op === 'isNotNull') return {sql:op === 'isNull' ? '?? IS NULL' : '?? IS NOT NULL', bindings:[name]};
                            const value = args[1].value;
                            if (value === null) return {sql:'0 = 1', bindings:[]};
                            const symbols = /** @type {Record<string, string>} */ ({eq:'=',ne:'<>',lt:'<',lte:'<=',gt:'>',gte:'>='});
                            return {sql:`(?? IS NOT NULL AND ?? ${symbols[op]} ?)`, bindings:[name,name,toDb(entity,{[name]:value}, pg, mysql)[name]]};
                        };
                        let q = query();
                        if (s.where) { const p = expr(s.where); q = q.whereRaw(p.sql,p.bindings); }
                        for (const o of s.orderBy) { q = q.orderByRaw('?? IS NULL ' + (o.nulls === 'first' ? 'DESC' : 'ASC'), [table(path)+'.'+o.attribute]).orderBy(table(path)+'.'+o.attribute,o.direction); }
                        if (s.limit !== null) q = q.limit(s.limit);
                        if (s.offset) q = q.offset(s.offset);
                            return {records:(/** @type {TeqFw_Dem_RDb_RawRow[]} */ (await q)).map(row => fromDb(entity,row,norm,dialect))};
                    }),
                };
            };
            /** @param {any} params @returns {Promise<any>} */
            const get = async function (params) {
                if (historyManaged && !initialized) fail('UNSUPPORTED','Model history must be initialized before repository access.');
                return getRepository(params);
            };
            /**
             * @returns {Promise<void>}
             */
            const createSchema = async function () {
                if (closed) fail('STORAGE','Provider is closed.');
                /** @type {string[]} */
                const created = [];
                /** @type {Array<{path: string, name: string, attributes: string[]}>} */
                const foreign = [];
                /**
                 * @param {any} trx
                 * @returns {Promise<void>}
                 */
                const execute = async function (trx) {
                    if (!deferredForeign) await ensureForeignKeys(trx);
                    if (hasEnums && !deferredForeign) await ensureEnumChecks(trx);
                    if (mysql) { const [rows] = await trx.raw('SELECT @@foreign_key_checks AS enabled, @@sql_mode AS mode'); if (Number(rows[0].enabled) !== 1 || !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(String(rows[0].mode))) fail('UNSUPPORTED', 'MariaDB foreign keys and strict mode are required.'); }
                    for (const path of Object.keys(model.entities)) if (await trx.schema.hasTable(table(path))) fail('CONFLICT', 'Target table already exists.');
                    for (const [path,entity] of Object.entries(model.entities)) {
                        await trx.schema.createTable(table(path), /** @param {any} t */ t => {
                            if (mysql) /** @type {any} */ (t).engine('InnoDB');
                            for (const a of entity.attributes) {
                                let c;
                                if (a.type.name === 'identity' && (/** @type {any} */ (a.type.profile)).type === 'int' && a.generation) { if (pg) t.specificType(a.name, 'bigint GENERATED BY DEFAULT AS IDENTITY').primary(); else if (mysql) t.specificType(a.name, 'bigint unsigned NOT NULL AUTO_INCREMENT').primary(); else t.increments(a.name); continue; }
                                const physical = codec.type({attribute:a,dialect,indexed:codec.indexed(entity,a.name)});
                                c = t.specificType(a.name,pg && physical==='text' ? 'text COLLATE "C"' : physical);
                                if (!a.nullable) c.notNullable();
                                if (a.type.name==='enum' && !mysql) c.checkIn((/** @type {any} */ (a.type.params)).values,enumConstraint(path,a.name));
                            }
                            if (mysql) for (const a of entity.attributes) if (a.type.name==='enum')
                                t.check(`?? IN (${/** @type {any} */ (a.type.params).values.map(()=>'?').join(',')})`,[a.name,.../** @type {any} */ (a.type.params).values],enumConstraint(path,a.name));
                            if (entity.primaryKey && !entity.attributes.some(a => a.type.name === 'identity' && (/** @type {any} */ (a.type.profile)).type === 'int' && a.generation)) t.primary(entity.primaryKey);
                            for (const [name, columns] of Object.entries(entity.uniqueKeys)) t.unique(columns, `${table(path)}_u_${name}`);
                            for (const [name, columns] of Object.entries(entity.indexes)) t.index(columns.attributes, `${table(path)}_i_${name}`);
                            if (!deferredForeign) for (const [index,[relationName,relation]] of Object.entries(entity.relations).entries()) {
                                const fk=t.foreign(relation.attributes,`${table(path)}_f_${index}`).references(relation.target.attributes).inTable(table(relation.target.path));
                                const onDelete=expectedForeignAction(relation,'onDelete');
                                const onUpdate=expectedForeignAction(relation,'onUpdate');
                                if (onDelete!=='DEFAULT') fk.onDelete(onDelete);
                                if (onUpdate!=='DEFAULT') fk.onUpdate(onUpdate);
                            }
                        });
                        created.push(path);
                    }
                    if (deferredForeign) for (const [path, entity] of Object.entries(model.entities)) {
                        for (const [index,[relationName,relation]] of Object.entries(entity.relations).entries()) {
                            const name = `${table(path)}_f_${index}`;
                            await trx.schema.alterTable(table(path), /** @param {any} t */ t => {
                                const fk=t.foreign(relation.attributes,name).references(relation.target.attributes).inTable(table(relation.target.path));
                                const onDelete=expectedForeignAction(relation,'onDelete');
                                const onUpdate=expectedForeignAction(relation,'onUpdate');
                                if (onDelete!=='DEFAULT') fk.onDelete(onDelete);
                                if (onUpdate!=='DEFAULT') fk.onUpdate(onUpdate);
                            });
                            foreign.push({path,name,attributes:relation.attributes});
                        }
                    }
                };
                try {
                    if (mysql) await execute(knex); else await knex.transaction(execute);
                } catch (error) {
                    if (mysql) {
                        try {
                            for (const relation of foreign.reverse()) await knex.schema.alterTable(table(relation.path), (/** @type {any} */ t)=>t.dropForeign(relation.attributes, relation.name));
                            for (const path of created.reverse()) await knex.schema.dropTableIfExists(table(path));
                        } catch { fail('STORAGE', 'Schema creation failed and cleanup was incomplete.'); }
                    }
                    mapError(error);
                }
            };
            /**
             * @param {object} params
             * @param {string} params.scope
             * @param {any} params.compilation
             * @returns {Promise<any>}
             */
            const initialize = async function (params) {
                const {scope,compilation}=params;
                shape({scope,compilation},['scope','compilation']);
                if (typeof scope !== 'string' || !scope || !compilation || typeof compilation.fingerprint !== 'string'
                    || typeof compilation.canonical?.domain !== 'string' || compilation.model !== model)
                    fail('INVALID_INPUT','A storage scope and its successful DEM compilation are required.');
                const snapshotPath='/dem/snapshot', applicationPath='/dem/application';
                if (!model.entities[snapshotPath] || !model.entities[applicationPath]) fail('UNSUPPORTED','The Effective DEM must include the ordinary DEM history entities.');
                const canonical = JSON.stringify(compilation.canonical);
                const canonicalization = `${compilation.canonical.domain}/${compilation.fingerprint.split(':',1)[0]}`;
                const expectedTables = Object.keys(model.entities).map(table).sort();
                const knownTables = await (async () => {
                    if (dialect === 'sqlite3') {
                        const rows = /** @type {TeqFw_Dem_RDb_RawRow[]} */ (await knex('sqlite_master').select('name').where('type','table').whereNot('name','like','sqlite_%'));
                        return rows.map(row=>row.name).sort();
                    }
                    if (pg) return /** @type {TeqFw_Dem_RDb_RawRow[]} */ ((await knex.raw("SELECT tablename AS name FROM pg_tables WHERE schemaname=current_schema()")).rows).map(row=>row.name).sort();
                    if (mysql) {
                        const [rows] = /** @type {[TeqFw_Dem_RDb_RawRow[], unknown]} */ (await knex.raw('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()'));
                        return rows.map(row=>row.name).sort();
                    }
                    fail('UNSUPPORTED','Cannot inspect tables in the selected SQL dialect.');
                })();
                if (knownTables.length === 0) await createSchema();
                else if (JSON.stringify(knownTables) !== JSON.stringify(expectedTables)) fail('UNSUPPORTED','Storage tables do not match the selected Effective DEM.');
                for (const path of Object.keys(model.entities)) await getRepository({path});
                const applications=await (await getRepository({path:applicationPath})).list({selection:{}});
                const scoped=/** @type {TeqFw_Dem_RDb_RawRow[]} */ (applications.records).filter(record=>record.scope===scope).sort((a,b)=>BigInt(/** @type {any} */ (a.id))>BigInt(/** @type {any} */ (b.id)) ? -1 : BigInt(/** @type {any} */ (a.id))<BigInt(/** @type {any} */ (b.id)) ? 1 : 0);
                if (scoped.length) {
                    const current=scoped[0];
                    if (current.outcome!=='confirmed') fail('UNSUPPORTED','The latest model application for this scope is not confirmed.');
                    const stored=(await (await getRepository({path:snapshotPath})).read({key:{kind:'primary',values:{id:current.target_id}}}))?.record;
                    if (!stored || stored.canonical!==canonical || stored.fingerprint!==compilation.fingerprint || stored.canonicalization!==canonicalization)
                        fail('UNSUPPORTED','The confirmed model for this storage scope differs from the selected Effective DEM.');
                    initialized=true;
                    return {created:false,snapshot:stored,application:current};
                }
                if (applications.records.length) fail('UNSUPPORTED','Storage already contains history for another scope.');
                const snapshots=await (await getRepository({path:snapshotPath})).list({selection:{limit:1}});
                if (snapshots.records.length) fail('UNSUPPORTED','Storage contains an unreferenced DEM snapshot.');
                for (const path of Object.keys(model.entities)) {
                    if (path===snapshotPath || path===applicationPath) continue;
                    const rows=await (await getRepository({path})).list({selection:{limit:1}});
                    if (rows.records.length) fail('UNSUPPORTED','Cannot confirm initial history for a populated application table.');
                }
                const snapshot=(await (await getRepository({path:snapshotPath})).create({record:{canonical,fingerprint:compilation.fingerprint,canonicalization,provenance:compilation.provenance ?? null}})).record;
                const application=(await (await getRepository({path:applicationPath})).create({record:{scope,source_id:null,target_id:snapshot.id,outcome:'confirmed',evidence:'Relational tables were created or verified against the selected Effective DEM.'}})).record;
                initialized=true;
                return {created:true,snapshot,application};
            };
            /** @param {any} params @returns {Promise<any>} */
            const execute=async function (params) {
                if (closed) fail('STORAGE','Provider is closed.');
                if (historyManaged && !initialized) fail('UNSUPPORTED','Model history must be initialized before repository access.');
                shape(params,['operations']);
                const commands=batchOps.validate({operations:params.operations});
                try {
                    return await knex.transaction(async (/** @type {any} */ trx)=>{
                        if (mysql && hasEnums) await ensureMariaEnumChecks(trx);
                        const backend=await adapter.open({model,connection:{getClient:()=>trx},...(runtime ? {runtime} : {}),[historyAccess]:true});
                        const results=[];
                        for (const command of commands) results.push(await (await backend.get({path:command.path}))[command.method](command.params));
                        return {results};
                    });
                } catch (error) {mapError(error);}
            };
            return {get, createSchema, initialize, execute, close:async function () {closed=true;}};
        };
    }
}
export const __deps__ = Object.freeze({default:Object.freeze({normalize:'TeqFw_Dem_Repository_Normalize$', selection:'TeqFw_Dem_Dto_Query_Selection__Factory$', errors:'TeqFw_Dem_Repository_Error$',codec:'TeqFw_Dem_RDb_Codec$',evaluate:'TeqFw_Dem_Repository_Select$',batch:'TeqFw_Dem_Repository_Batch$'})});
