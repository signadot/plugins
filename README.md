# Signadot Plugins

## Overview

This repository contains a set of example plugins for use with Signadot.
You can take this as a base for developing your own Signadot Plugins.
For more information, please refer our documentation at [sandbox-resources](https://www.signadot.com/docs/concepts/resources)

- [`k8s-apply`](./k8s-apply/): A plugin to provision Kubernetes resources.
- [`mariadb`](./mariadb/): A plugin that provisions a temporary mariadb server.
- [`terraform`](./terraform/): A plugin that demonstrate how to use terraform to provision resources.
- [`postgres-vault`](./postgres-vault/): A plugin integrated with [hashicorp vault](https://www.vaultproject.io/) that provisions a temporary postgres database.
- [`amazon-sqs`](./amazon-sqs/): A plugin that provisions temporary queues in Amazon SQS.
- [`clickhouse`](./clickhouse/): A plugin that gives each sandbox a zero-copy branch of a ClickHouse database, by hard-linking its partitions.
- [`neon`](./neon/): A plugin that gives each sandbox its own copy-on-write Neon Postgres branch, in two interchangeable implementations: the Neon API and the `neonctl` CLI. See the [Neon database branching tutorial](https://www.signadot.com/docs/tutorials/neon-database-branching?utm_source=github&utm_medium=readme&utm_campaign=plugins&utm_content=root).
- [`example-python`](./example-python/): An example plugin that runs arbitrary Python code during the creation and deletion of a sandbox.

## Using the examples

Each plugin contains usage documentation in a README.md.  You will need to have 
an active [Signadot installation](https://www.signadot.com/docs/installation/signadot-operator).

The directory [`example-baseline`](./example-baseline/) contains a sample deployment
that can be used to spin up sandboxes for each example.  Each example contains
a `example-sandbox.yaml` file that forks the example baseline.

## Community

To file an issue, please use our [community issue tracker](https://github.com/signadot/community/issues).

