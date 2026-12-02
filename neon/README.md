# Neon Branch Plugin

A [Signadot resource plugin](https://www.signadot.com/docs/reference/resource-plugins?utm_source=github&utm_medium=readme&utm_campaign=plugins&utm_content=neon)
that gives every sandbox its own [Neon](https://neon.com) Postgres database branch. When a sandbox
starts, the plugin branches your Neon database and hands the branch's connection string to the
sandbox's forked services. When the sandbox is deleted, the plugin deletes the branch.

A Neon branch is a copy-on-write clone of its parent: it has the parent's schema and data from
the start, takes seconds to create whatever the database's size, and stores only the data that
changes. Tests in the sandbox can insert, delete and migrate freely, and the shared database
never changes. Use it to test schema migrations, seed data and destructive tests against
realistic data, with an isolated database for every pull request, developer or coding agent.

The plugin comes in two implementations with the same name, parameters and outputs, so a sandbox
spec works with either:

| | [`plugin.yaml`](./plugin.yaml): Neon API (recommended) | [`plugin-neonctl.yaml`](./plugin-neonctl.yaml): neonctl CLI |
|---|---|---|
| How it calls Neon | Node.js scripts that call the [Neon API v2](https://neon.com/docs/reference/api-reference) with `fetch` | Shell scripts that run the [`neonctl`](https://neon.com/docs/reference/neon-cli) CLI |
| Installs at run time | Nothing | `neonctl` from npm, in every step |
| Create step, median of 3 runs | **2.2s** | **12.2s**, 8.1s of it installing `neonctl` |
| Sandbox ready, from `signadot sandbox apply` | 8-9s | 16-19s |
| Sandbox deleted | 9-10s | 19-27s |
| Retries while Neon is busy | `423`, `429` and `503`, with backoff | `423` (built into neonctl) |
| Waits for the branch's compute to start | Yes | No: the first connection starts it |
| Choose it when | You want the fastest, self-contained steps | You already standardize on `neonctl`, or want to extend the scripts with other CLI commands |

Install one of them. Both run on the `node:24-alpine` image. We measured the times above with
sandboxes that request only the plugin, three of each, on a local kind cluster and a Neon project
in `aws-us-west-2`. Every create and delete step logs its own timing, so you can
[compare the two on your cluster](#compare-the-two-implementations).

## How It Works

```mermaid
flowchart LR
  plugin[["neon-branch<br/>plugin"]] -.->|"create / delete"| branch[("signadot/my-feature/usersDb-…<br/>branch")]
  base["users-service<br/>baseline"] --> main[("main<br/>branch")]
  fork["users-service<br/>sandbox fork"] -->|"DATABASE_URL from<br/>plugin output"| branch
  main -.->|copy-on-write| branch
```

When a sandbox that requests the plugin is created, the plugin's `createbranch` step:

1. Creates a branch named `signadot/<sandbox name>/<resource name>-<routing key>` from the
   `parent-branch` you give, or from the project's default branch, with a read-write compute.
2. Looks up the owner of `database-name` (unless you give `role-name`) and gets the branch's
   direct and pooled connection strings for that database and role.
3. Outputs the connection strings, the compute's host, and the branch's ID and name.

The sandbox starts its forked workloads only after this step finishes, with the outputs you map
into their environment, so the forks connect to the branch and the baseline keeps using the
parent. A branch keeps the parent's roles and their passwords, so only the host differs from the
parent's connection string.

When the sandbox is deleted, or its `ttl` expires, the `deletebranch` step deletes the branch by
its ID. A branch that is already gone counts as deleted, so the step always finishes.

The routing key in the branch name is unique to the sandbox, so a branch with that name can only
be left over from the same sandbox, for example after a failed delete. The create step replaces
it, so a sandbox always starts from the parent's current data. If the create step fails after it
made the branch, it deletes the branch before it exits.

## Prerequisites

- A Neon project, and a [Neon API key](https://neon.com/docs/manage/api-keys#create-a-personal-api-key)
  that can create and delete branches in it. A project-scoped organization key limits the
  plugin to that project.
- The Signadot Operator installed in your cluster, and the runner able to reach
  `console.neon.tech` over HTTPS (the neonctl implementation also needs `registry.npmjs.org`).
- A Kubernetes Secret named `neon-api-credentials`, with the key `NEON_API_KEY`, in the namespace
  the plugin runs in (`signadot` by default):

```bash
kubectl -n signadot create secret generic neon-api-credentials \
  --from-literal=NEON_API_KEY='<your-neon-api-key>'
```

## Installation

1. If the Secret is in another namespace or has another name, edit `spec.runner.namespace` and
   `secretKeyRef` in the plugin file you chose.
2. Apply the plugin, from this directory:

```bash
signadot resourceplugin apply -f plugin.yaml           # Neon API implementation
# or
signadot resourceplugin apply -f plugin-neonctl.yaml   # neonctl implementation
```

Both files publish `neon-branch`. To switch implementations, delete the plugin first
(`signadot resourceplugin delete neon-branch`), or publish the other one as a new version by
changing its `name` to, for example, `neon-branch@0.1.0`.

## Sandbox Parameters

| Parameter       | Description                                                                                      | Example                    |
|-----------------|--------------------------------------------------------------------------------------------------|----------------------------|
| `project-id`    | Neon project ID                                                                                  | `sparkling-queen-66410086` |
| `parent-branch` | Optional. Name or ID of the branch to branch from. Defaults to the project's default branch      | `main`                     |
| `database-name` | Optional. Database for the connection strings. Defaults to `neondb`                              | `neondb`                   |
| `role-name`     | Optional. Postgres role for the connection strings. Defaults to the owner of `database-name`     | `neondb_owner`             |

## Plugin Outputs

Sandboxes read these as `createbranch.<output>`:

| Output                     | Description                                                     | Example                                             |
|----------------------------|-----------------------------------------------------------------|-----------------------------------------------------|
| `connection-string`        | Direct Postgres connection string for the branch, with password | `postgresql://neondb_owner:…@ep-…neon.tech/neondb?…` |
| `pooled-connection-string` | The same through Neon's PgBouncer pooler                         | `postgresql://neondb_owner:…@ep-…-pooler…/neondb?…` |
| `host`                     | Host of the branch's compute                                     | `ep-cool-darkness-a1b2c3d4.us-east-2.aws.neon.tech` |
| `branch-id`                | Neon branch ID                                                   | `br-wild-sun-a5xyz123`                              |
| `branch-name`              | Neon branch name                                                 | `signadot/my-feature/usersDb-…`                     |

## Usage

Request a branch in the sandbox spec, and give its connection string to the forked workload in
place of the shared database's:

```yaml
resources:
  - name: usersDb
    plugin: neon-branch
    params:
      project-id: sparkling-queen-66410086
      parent-branch: main
      database-name: neondb

forks:
  - forkOf:
      kind: Deployment
      namespace: default
      name: users-service
    customizations:
      env:
        - name: DATABASE_URL
          valueFrom:
            resource:
              name: usersDb
              outputKey: createbranch.connection-string
```

If your service reads `PGHOST`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` instead of a URL, map
only `createbranch.host` to `PGHOST`: the role, password and database are the same as the
parent's.

### Try it with the example baseline

[`example-sandbox.yaml`](./example-sandbox.yaml) forks the
[`example-baseline`](../example-baseline/) application, which echoes its environment. Install the
baseline, then create the sandbox, replacing `<cluster-name>`, `<namespace>` and `<project-id>`:

```bash
kubectl -n <namespace> apply -f ../example-baseline/k8s
signadot sandbox apply -f ./example-sandbox.yaml \
  --set cluster=<cluster-name> --set namespace=<namespace> --set project-id=<project-id>
```

The sandbox's preview endpoint shows `PGHOST` and `NEON_BRANCH` set to the branch, and the branch
appears in the Neon Console and in `neonctl branches list`.

### Full tutorial

The [Neon database branching tutorial](https://www.signadot.com/docs/tutorials/neon-database-branching?utm_source=github&utm_medium=readme&utm_campaign=plugins&utm_content=neon)
walks through this plugin with a Node.js users service: it creates a sandbox with its own
branch, writes test data through the sandbox, and checks that the parent never changes. Its code
is in [signadot/examples](https://github.com/signadot/examples/tree/main/neon-branching-tutorial).

## Compare the two implementations

Every step logs one line with its timing, split into the time spent installing tools and the time
spent on Neon:

```
neon-branch timing: implementation=neon-api step=createbranch total=2.4s install=0.0s neon=2.4s
neon-branch timing: implementation=neonctl step=createbranch total=12.2s install=8.3s neon=4.0s
```

Read it for any sandbox with:

```bash
signadot logs --sandbox <sandbox> --resource <resource> --step createbranch -c main | grep 'neon-branch timing'
```

[`compare-timing.sh`](./compare-timing.sh) collects that line from the create step of each
sandbox you name, or of every sandbox that uses the plugin when you name none, and prints the
median per implementation and how much faster the Neon API implementation was. Step logs last as
long as the sandbox, so run it while the sandboxes exist.

To run both implementations side by side, publish the neonctl one under a prerelease version.
`0.0.0-neonctl` sorts below `0.0.0`, so sandboxes that ask for plain `neon-branch` keep getting
the Neon API implementation, and a sandbox that asks for `neon-branch@0.0.0-neonctl` gets the
neonctl one:

```bash
sed 's/^name: neon-branch$/name: neon-branch@0.0.0-neonctl/' plugin-neonctl.yaml > plugin-neonctl-compare.yaml
signadot resourceplugin apply -f plugin-neonctl-compare.yaml
```

Then create one sandbox with each, and compare them:

```bash
./compare-timing.sh compare-api compare-neonctl
```

```
SANDBOX                      RESOURCE     IMPLEMENTATION     TOTAL  INSTALL     NEON
compare-api                  usersDb      neon-api            2.9s     0.0s     2.9s
compare-neonctl              usersDb      neonctl            12.2s     8.3s     4.0s

neon-api: median create step   2.9s over 1 run(s)
neonctl:  median create step  12.2s over 1 run(s)

The Neon API implementation was 4.2x faster: 9.3s less per sandbox.
```

Step 8 of the [tutorial](https://github.com/signadot/examples/tree/main/neon-branching-tutorial#8-optional-compare-the-neonctl-implementation)
walks through this with a forked service.

## Limitations

- Every sandbox uses one branch of your Neon project, so the number of sandboxes that can run at
  once is bounded by your plan's branch limit per project (10 on the Free plan, including the
  default branch).
- Neon does not delete a branch that has child branches. If you branch from a sandbox's branch,
  delete those branches before you delete the sandbox, or its delete step fails.
- If the parent branch is protected, Neon gives the new branch's roles new passwords. The
  connection strings the plugin outputs already contain them.
- The connection strings contain the role's password. Signadot passes them to the forked
  workloads as environment variables, so anyone who can read those pods' specs can read them.
- The neonctl implementation installs `neonctl` from npm in every step. To avoid that, build a
  runner image with `neonctl` installed, use it as `spec.runner.image`, and remove the
  `npm install` lines from the scripts.

## FAQ

### How do I give every pull request its own Neon database on Kubernetes?

Create a Signadot sandbox for the pull request that requests this plugin under `resources`, and
map `createbranch.connection-string` to the forked service's database setting. The sandbox gets a
Neon branch of your database, the forked service connects to it, and the branch is deleted with
the sandbox.

### Does a Neon branch copy the database?

No. A branch shares the parent's storage, copy-on-write, so creating it takes seconds whatever the
database's size, and it stores only the data the sandbox changes.

### How long does it take to create a Neon branch for a sandbox?

With the Neon API implementation, the create step took 2 to 3 seconds in our runs, including
waiting for the branch's compute to start. A sandbox that forks a service was ready in about 18
seconds on a local kind cluster, most of it spent starting the forked pod.

### Can a sandbox change the shared database?

No. The forked workloads connect to the branch, and writes, deletes and schema migrations on a
branch never reach its parent. The baseline keeps using the parent.

### What happens to the branch when the sandbox is deleted?

The plugin's delete step deletes it, including when the sandbox's `ttl` expires. If a delete step
fails, for example because the branch has child branches, the sandbox stays in deletion and
`signadot logs --sandbox <name> --resource <resource>` shows why. Every branch the plugin creates
is named `signadot/<sandbox name>/...`, so leftovers are easy to find with
`neonctl branches list`.

### Which implementation should I use?

The Neon API implementation, unless you have a reason to run `neonctl`. It installs nothing at
run time, so its create step took a median 2.2s against 12.2s for the neonctl implementation in
our runs, its steps don't depend on npm, and it retries on rate limits and waits until the
branch's compute is ready. Both have the same parameters and outputs, and both log their timing,
so you can [compare them on your cluster](#compare-the-two-implementations).

### Does Neon need the sandbox's routing key?

No. The forked workload connects to its branch directly, so the routing key never reaches Neon.
Signadot routes requests with the routing key to the forked workload, which uses the branch
through its environment.

## Removing the Plugin

Delete all sandboxes that use the plugin, so that it deletes their branches, then uninstall it,
along with the `0.0.0-neonctl` version if you published it to compare:

```bash
signadot resourceplugin delete neon-branch
signadot resourceplugin delete neon-branch@0.0.0-neonctl
```

## File Structure

```
neon/
├── plugin.yaml                    # Resource plugin spec, Neon API implementation
├── plugin-neonctl.yaml            # Resource plugin spec, neonctl implementation
├── plugin/
│   ├── create-branch.js           # Creates the branch through the Neon API
│   ├── delete-branch.js           # Deletes the branch through the Neon API
│   ├── create-branch-neonctl.sh   # Creates the branch with neonctl
│   └── delete-branch-neonctl.sh   # Deletes the branch with neonctl
├── compare-timing.sh              # Compares the two implementations' create-step timing
├── example-sandbox.yaml           # Example sandbox using the plugin
└── README.md
```
