# @teqfw/dem-rdb

<img src="skills/teqfw-dem-rdb/assets/teqfw.png" alt="TeqFW" width="64">

[![npm version](https://img.shields.io/npm/v/@teqfw/dem-rdb)](https://www.npmjs.com/package/@teqfw/dem-rdb)
[![CI](https://github.com/teqfw/dem-rdb/actions/workflows/ci.yml/badge.svg)](https://github.com/teqfw/dem-rdb/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@teqfw/dem-rdb)](LICENSE)
[![Agent Skill](https://img.shields.io/badge/Agent%20Skill-included-blue)](skills/teqfw-dem-rdb/SKILL.md)

> **Human-governed. Agent-built. Agent-ready.**

Persist TeqFW DEM models in relational databases while application code uses portable entity repositories.

## Why use it

The adapter projects logical entities to SQL tables, so server features can use DEM repositories for CRUD, list and atomic batches. The host selects the database, composes the model and manages connections.

## Getting started

Requires Node.js 22 or newer. Install DEM, its DI peer and a Knex driver (SQLite here):

```sh
npm install @teqfw/dem @teqfw/dem-rdb@^2.3.0 @teqfw/di better-sqlite3
```

For SQLite, `better-sqlite3` is preferred. Alternatively install `sqlite3` and
set the Knex client to `sqlite3`. Both drivers require a single-connection pool.
The host installs its chosen driver; neither is a production dependency of DEM-RDB.

Follow the complete [SQLite quick start](skills/teqfw-dem-rdb/references/getting-started.md)
to compose the Container, compile a model, create a table and read back a record.
It prints `Ada`. The skill also covers CFG and history-managed storage.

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
