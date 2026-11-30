# @teqfw/dem-rdb

<img src="skills/teqfw-dem-rdb/assets/teqfw.png" alt="TeqFW" width="64">

[![npm version](https://img.shields.io/npm/v/@teqfw/dem-rdb)](https://www.npmjs.com/package/@teqfw/dem-rdb)
[![CI](https://github.com/teqfw/dem-rdb/actions/workflows/ci.yml/badge.svg)](https://github.com/teqfw/dem-rdb/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@teqfw/dem-rdb)](LICENSE)
[![Agent Skill](https://img.shields.io/badge/Agent%20Skill-included-blue)](skills/teqfw-dem-rdb/SKILL.md)

> **Human-governed. Agent-built. Agent-ready.**

Persist TeqFW DEM models in relational databases while application code uses portable entity repositories.

## Why use it

The adapter projects entities to SQL tables and implements CRUD, list and atomic batches. The host selects the database, composes the model and manages connections.

## Getting started

Requires Node.js 22 or newer. Install DEM, its DI peer and a Knex driver (SQLite here):

```sh
npm install @teqfw/dem @teqfw/dem-rdb @teqfw/di sqlite3
```

Register CFG, DEM and DEM-RDB namespaces in the host Container, load CFG with a `TEQFW_DEM_RDB` fragment, and compile the application schema together with the DEM infrastructure descriptor. With `container` and `compilation` prepared, initialize the scope and create a user:

```js
const config = await container.get('TeqFw_Dem_RDb_Config$');
const connection = await container.get('TeqFw_Dem_RDb_Connection$');
await connection.init(config.get());
const adapter = await container.get('TeqFw_Dem_RDb_Adapter$');
const backend = await adapter.open({model: compilation.model, connection});
const state = await backend.initialize({scope: 'main', compilation});
const users = await backend.get({path: '/app/user'});
const {record} = await users.create({record: {name: 'Ada'}});
await backend.close();
await connection.disconnect();
```

The model must declare `/app/user` with a generated identity and a `name` attribute. See the skill for full composition and configuration.

## Agent Skill

The package includes the version-matched [teqfw-dem-rdb skill](skills/teqfw-dem-rdb/SKILL.md).
A host can mount it in its agent catalog:

```sh
mkdir -p .agents/skills
ln -s ../../node_modules/@teqfw/dem-rdb/skills/teqfw-dem-rdb .agents/skills/teqfw-dem-rdb
```

A global skill is another option. Installation does not activate skills automatically.

## Scope and limitations

SQLite, PostgreSQL and MariaDB require their respective Knex drivers and engine-specific configuration. Initialization validates history but does not migrate data. Engine capabilities and extension support differ; see the skill for setup and constraints.

## Part of Tequila Framework

Tequila Framework (TeqFW) is an open-source JavaScript platform for building and
evolving modular web applications with AI coding agents under human direction.
Alex Gusev created and governs the platform; Codex agents write and maintain its
code under his direction. Package Agent Skills give coding agents version-matched
guidance; deployed applications do not require an agent to run.

[TeqFW website](https://teqfw.com/) · [TeqFW packages](https://github.com/teqfw) ·
[ADSM](https://leanpub.com/adsm-en) ·
[Platform Agent Skill on npm](https://www.npmjs.com/package/@flancer32/skill-teqfw-platform) ·
[Alex Gusev](https://wiredgeese.com/) · [GitHub](https://github.com/flancer64)

## License

[Apache License 2.0](LICENSE).
