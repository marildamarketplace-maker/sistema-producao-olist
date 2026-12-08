import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm, access, realpath, stat, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const launcher = readFileSync(join(process.cwd(), "iniciar-worker.sh"), "utf8");
const launcherV2 = readFileSync(join(process.cwd(), "iniciar-worker-v2.sh"), "utf8");
const funcao = launcher.slice(launcher.indexOf("preparar_e_iniciar() {"), launcher.lastIndexOf("\npreparar_e_iniciar"));

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "iniciar-worker-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remoto = join(root, "remote.git"), projeto = join(root, "checkout"), bin = join(root, "bin");
  const git = (args: string[], cwd = root) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git(["init", "--bare", remoto]);
  git(["clone", remoto, projeto]);
  git(["config", "user.email", "teste@example.invalid"], projeto);
  git(["config", "user.name", "Teste"], projeto);
  await writeFile(join(projeto, "iniciar-worker.sh"), launcher);
  await writeFile(join(projeto, "package-lock.json"), "{}");
  await writeFile(join(projeto, ".gitignore"), ".next/\n.cache/\n.turbo/\n");
  git(["add", "."], projeto);
  git(["commit", "-m", "fixture"], projeto);
  git(["push", "-u", "origin", "HEAD"], projeto);
  await mkdir(bin);
  const log = join(root, "commands.log"), nodeArgs = join(root, "node-args.log"), workerEnv = join(root, "worker.env");
  await writeFile(workerEnv, "AUTOMATIZACAO_BROWSER_ARTIFACTS_DIR=/pasta/configurada\n");
  await writeFile(join(bin, "npm"), '#!/bin/bash\nprintf "npm %s\\n" "$*" >> "$TEST_LOG"\nif [[ "$1" == ci && "${POSTGRES_DIRECT_URL:-}" != postgresql://worker:worker@127.0.0.1:1/worker_generate_only ]]; then exit 2; fi\nif [[ "${TEST_FAIL_NPM:-}" == true ]]; then exit 1; fi\n', { mode: 0o755 });
  await writeFile(join(bin, "node"), String.raw`#!/bin/bash
if [[ "$*" == *--print* ]]; then exec "$TEST_NODE_REAL" "$@"; fi
if [[ "$*" == *scripts/iniciar-workers.ts* ]]; then
  printf "supervisor\n" >> "$TEST_LOG"
  printf '%s\n' "$@" > "$TEST_NODE_ARGS"
  printf '%s\n' "$AUTOMATIZACAO_WORKER_MOTOR" > "$TEST_NODE_MOTOR"
elif [[ "$*" == *scripts/automatizacao-worker-v2.ts* ]]; then
  printf "v2-validar\n" >> "$TEST_LOG"
  printf '%s\n' "$@" > "$TEST_NODE_ARGS"
  printf '%s\n' "$AUTOMATIZACAO_WORKER_MOTOR" > "$TEST_NODE_MOTOR"
else printf "node\n" >> "$TEST_LOG"; fi
`, { mode: 0o755 });
  await mkdir(join(projeto, ".next"));
  await writeFile(join(projeto, ".next", "cache"), "regeneravel");
  const run = (failNpm = false, opcoes: {
    motorForcado?: string; validar?: boolean; argumentos?: string[]; env?: NodeJS.ProcessEnv;
  } = {}) => spawnSync("/bin/bash", ["-c", `set -euo pipefail\n${funcao}\ncd -- "$project_dir"\npreparar_e_iniciar "$@"`,
    "iniciar-worker-test", ...(opcoes.argumentos ?? [])], {
    cwd: projeto, encoding: "utf8", env: { ...process.env, AUTOMATIZACAO_WORKER_MOTOR: undefined,
      ...opcoes.env, PATH: `${bin}:${process.env.PATH}`, project_dir: projeto, worker_env: workerEnv,
      worker_motor_forcado: opcoes.motorForcado, validar_somente: String(opcoes.validar ?? false),
      TEST_NODE_REAL: process.execPath, TEST_LOG: log, TEST_NODE_ARGS: nodeArgs,
      TEST_NODE_MOTOR: join(root, "motor.log"), TEST_FAIL_NPM: String(failNpm) },
  });
  return { root, projeto, bin, git, log, nodeArgs, workerEnv, run };
}

test("iniciador atualiza Git, limpa cache, recria dependências e preserva configuração", async (t) => {
  const f = await fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  await assert.rejects(access(join(f.projeto, ".next")));
  assert.equal(await readFile(f.workerEnv, "utf8"), "AUTOMATIZACAO_BROWSER_ARTIFACTS_DIR=/pasta/configurada\n");
  assert.equal(await readFile(f.log, "utf8"), "npm cache verify\nnpm ci --include=dev\nnode\nnode\nsupervisor\n");
  assert.equal(await readFile(join(f.root, "motor.log"), "utf8"), "V1\n");
});

test("V2 explícito prevalece sobre ambiente V1 e carrega overrides depois da configuração existente", async t => {
  const f = await fixture(t);
  const override = join(f.root, "worker-v2.env");
  await writeFile(f.workerEnv, "AUTOMATIZACAO_BROWSER_ARTIFACTS_DIR=/pasta/configurada\nAUTOMATIZACAO_WORKER_MOTOR=V1\n");
  await writeFile(override, "AUTOMATIZACAO_WORKER_MOTOR=V1\n");
  const r = f.run(false, { motorForcado: "V2", env: { NODE_ENV: "test", AUTOMATIZACAO_WORKER_MOTOR: "V1" } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(await readFile(join(f.root, "motor.log"), "utf8"), "V2\n");
  const args = (await readFile(f.nodeArgs, "utf8")).trim().split("\n");
  assert.deepEqual(args, [`--env-file=${f.workerEnv}`, `--env-file=${override}`, "--import", "tsx", "scripts/iniciar-workers.ts"]);
});

test("V1 ignora o arquivo opcional do V2 e a seleção V2 salva continua válida", async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, "worker-v2.env"), "AUTOMATIZACAO_WORKER_MOTOR=V2\n");
  assert.equal(f.run().status, 0);
  assert.doesNotMatch(await readFile(f.nodeArgs, "utf8"), /worker-v2\.env/);
  await writeFile(f.workerEnv, "AUTOMATIZACAO_BROWSER_ARTIFACTS_DIR=/pasta/configurada\nAUTOMATIZACAO_WORKER_MOTOR=V2\n");
  assert.equal(f.run().status, 0);
  assert.match(await readFile(f.nodeArgs, "utf8"), /worker-v2\.env/);
  assert.equal(await readFile(join(f.root, "motor.log"), "utf8"), "V2\n");
});

test("validar V2 executa somente a verificação sem iniciar o supervisor ou exigir overrides", async t => {
  const f = await fixture(t);
  const r = f.run(false, { motorForcado: "V2", validar: true });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(await readFile(f.log, "utf8"), "npm cache verify\nnpm ci --include=dev\nnode\nv2-validar\n");
  assert.deepEqual((await readFile(f.nodeArgs, "utf8")).trim().split("\n"), [
    `--env-file=${f.workerEnv}`, "--import", "tsx", "scripts/automatizacao-worker-v2.ts", "--validar",
  ]);
});

test("V2 sem evidências preserva os arquivos privados na execução e na validação", async t => {
  const f = await fixture(t), override = join(f.root, "worker-v2.env");
  const base = "AUTOMATIZACAO_WORKER_TOKEN=credencial-ficticia-privada\nTRABALHOS_IA_WORKER_TOKEN=ia-ficticio\n";
  const propria = "AUTOMATIZACAO_V2_TAMANHO_LOTE=1\n";
  await writeFile(f.workerEnv, base, { mode: 0o600 });
  await chmod(f.workerEnv, 0o600);
  await writeFile(override, propria, { mode: 0o600 });
  for (const validar of [false, true]) {
    const r = f.run(false, { motorForcado: "V2", validar, env: { NODE_ENV: "test", HOME: f.root } });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /evidências|credencial-ficticia-privada|ia-ficticio/);
    assert.equal(await readFile(f.workerEnv, "utf8"), base);
    assert.equal(await readFile(override, "utf8"), propria);
    assert.equal((await stat(f.workerEnv)).mode & 0o777, 0o600);
    assert.equal((await stat(override)).mode & 0o777, 0o600);
    await assert.rejects(access(join(f.root, ".local/share/meury-browser/artefatos")));
  }
  assert.equal(await readFile(f.log, "utf8"), "npm cache verify\nnpm ci --include=dev\nnode\nsupervisor\nnpm cache verify\nnpm ci --include=dev\nnode\nv2-validar\n");
});

test("motor inválido ou validação V1 não iniciam consumidores", async t => {
  const f = await fixture(t);
  const r = f.run(false, { env: { NODE_ENV: "test", AUTOMATIZACAO_WORKER_MOTOR: "segredo-invalido" } });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /deve ser V1 ou V2/);
  assert.doesNotMatch(r.stdout + r.stderr, /segredo-invalido/);
  assert.notEqual(f.run(false, { validar: true }).status, 0);
  assert.doesNotMatch(await readFile(f.log, "utf8"), /supervisor|v2-validar/);
});

test("iniciador dedicado encaminha a seleção explícita e os argumentos ao iniciador compartilhado", async t => {
  const root = await mkdtemp(join(tmpdir(), "iniciar-worker-v2-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "iniciar-worker-v2.sh"), args = join(root, "args.log");
  await writeFile(script, launcherV2);
  await writeFile(join(root, "iniciar-worker.sh"), '#!/bin/bash\nprintf "%s\\n" "$@" > "$TEST_ARGS"\n');
  const r = spawnSync("bash", [script, "--validar"], { encoding: "utf8", env: { ...process.env, TEST_ARGS: args, AUTOMATIZACAO_WORKER_MOTOR: "V1" } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(await readFile(args, "utf8"), "--v2\n--validar\n");
});

test("abertura no terminal preserva seleção V2 e validação sem executar a preparação", async t => {
  const root = await mkdtemp(join(tmpdir(), "iniciar-worker-terminal-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "iniciar-worker.sh"), args = join(root, "args.log"), bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(script, launcher);
  await writeFile(join(bin, "xfce4-terminal"), '#!/bin/bash\nprintf "%s\\n" "$@" > "$TEST_ARGS"\n', { mode: 0o755 });
  const r = spawnSync("bash", [script, "--v2", "--validar"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_ARGS: args } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual((await readFile(args, "utf8")).trim().split("\n"), ["--hold", "--execute", "bash", await realpath(script), "--v2", "--validar"]);
});

test("alteração local impede pull e instalação sem apagar arquivos", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.projeto, "package-lock.json"), "alteração local");
  const r = f.run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /alterações locais/);
  await assert.rejects(access(f.log));
  await access(join(f.projeto, ".next", "cache"));
});

test("commit local e falha de fetch impedem inicialização", async (t) => {
  const f = await fixture(t);
  f.git(["commit", "--allow-empty", "-m", "local"], f.projeto);
  assert.match(f.run().stdout, /commits locais/);
  f.git(["remote", "set-url", "origin", join(f.root, "nao-existe")], f.projeto);
  assert.notEqual(f.run().status, 0);
  await assert.rejects(access(f.log));
});

test("falha no npm impede iniciar o worker", async (t) => {
  const f = await fixture(t);
  assert.notEqual(f.run(true).status, 0);
  assert.doesNotMatch(await readFile(f.log, "utf8"), /node/);
});

test("pull aplica commit remoto antes de instalar", async (t) => {
  const f = await fixture(t);
  const produtor = join(f.root, "produtor");
  f.git(["clone", join(f.root, "remote.git"), produtor]);
  f.git(["config", "user.email", "teste@example.invalid"], produtor);
  f.git(["config", "user.name", "Teste"], produtor);
  await writeFile(join(produtor, "atualizacao.txt"), "nova versao");
  f.git(["add", "."], produtor);
  f.git(["commit", "-m", "atualizacao remota"], produtor);
  f.git(["push"], produtor);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(await readFile(join(f.projeto, "atualizacao.txt"), "utf8"), "nova versao");
  assert.equal(f.git(["rev-parse", "HEAD"], f.projeto), f.git(["rev-parse", "HEAD"], produtor));
});

test("iniciador atualizado pelo pull reinicia preservando seleção V2 e validação", async t => {
  const f = await fixture(t);
  const produtor = join(f.root, "produtor");
  f.git(["clone", join(f.root, "remote.git"), produtor]);
  f.git(["config", "user.email", "teste@example.invalid"], produtor);
  f.git(["config", "user.name", "Teste"], produtor);
  await writeFile(join(produtor, "iniciar-worker.sh"), `${launcher}\n# Atualização do iniciador\n`);
  f.git(["add", "iniciar-worker.sh"], produtor);
  f.git(["commit", "-m", "atualizacao do iniciador"], produtor);
  f.git(["push"], produtor);
  await writeFile(join(f.bin, "bash"), '#!/bin/bash\nprintf "%s\\n" "$@" > "$TEST_NODE_ARGS"\n', { mode: 0o755 });
  const r = f.run(false, { motorForcado: "V2", validar: true, argumentos: ["--v2", "--validar"] });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /iniciador foi atualizado/);
  assert.deepEqual((await readFile(f.nodeArgs, "utf8")).trim().split("\n"), [await realpath(join(f.projeto, "iniciar-worker.sh")), "--v2", "--validar"]);
  await assert.rejects(access(f.log));
});
