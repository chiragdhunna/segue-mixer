import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));

function run(t, args) {
  const cwd = mkdtempSync(path.join(tmpdir(), "segue cli "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // One file reaches the song count check without invoking ffmpeg.
  writeFileSync(path.join(cwd, "one.wav"), "");
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

for (const [args, status] of [[["--help"], 0], [[], 1]]) {
  test(`CLI prints usage for ${args[0] || "no arguments"}`, (t) => {
    const result = run(t, args);
    assert.equal(result.status, status);
    assert.match(result.stdout, /node cli\.js <folder or files>/);
    assert.equal(result.stderr, "");
  });
}

for (const [args, message] of [
  [["one.wav", "--length", "huge"], /--length must be short, balanced or long/],
  [["one.wav", "-o", "mix.mp3"], /output file must end in \.wav/],
  [["missing.wav"], /Not found: missing\.wav/],
  [["one.wav"], /Need at least two songs/],
]) {
  test(`CLI rejects ${args.join(" ")}`, (t) => {
    const result = run(t, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, "");
  });
}

test("CLI leaves the output file out when it is the same file under another name", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "segue cli "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const songs = path.join(cwd, "songs");
  mkdirSync(songs);
  writeFileSync(path.join(songs, "s1.wav"), "song-one");
  writeFileSync(path.join(songs, "s2.wav"), "song-two");
  // An old mix already in the folder; the new output points at the same file.
  writeFileSync(path.join(songs, "Mix.wav"), "old-mix-bytes");
  linkSync(path.join(songs, "Mix.wav"), path.join(cwd, "mix.wav"));

  const result = spawnSync(process.execPath, [cli, songs, "-o", path.join(cwd, "mix.wav")], { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  assert.match(result.stdout, /Leaving out Mix\.wav \(that is the output file\)\./);
  assert.equal(result.stdout.match(/Leaving out/g).length, 1);
  // The song file must never be opened for writing.
  assert.equal(readFileSync(path.join(songs, "Mix.wav"), "utf8"), "old-mix-bytes");
  assert.equal(readFileSync(path.join(cwd, "mix.wav"), "utf8"), "old-mix-bytes");
});

test("CLI refuses when the output file is explicitly named as an input song", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "segue cli "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, "s1.wav"), "");
  writeFileSync(path.join(cwd, "mix.wav"), "original");
  linkSync(path.join(cwd, "mix.wav"), path.join(cwd, "alias.wav"));

  const result = spawnSync(process.execPath, [cli, "s1.wav", "alias.wav", "-o", "mix.wav"], { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The output file is also listed as an input: alias\.wav/);
  assert.match(result.stderr, /Choose a different output name with -o\./);
  assert.equal(readFileSync(path.join(cwd, "mix.wav"), "utf8"), "original");
});

test("CLI rejects a missing output directory before decoding any input", (t) => {
  const result = run(t, ["one.wav", "-o", "missing-folder/mix.wav"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The folder for the output file does not exist: .*missing-folder/);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /Error:|\bat file:/);
});

test("CLI rejects a non-directory output parent before decoding", (t) => {
  const result = run(t, ["one.wav", "-o", "one.wav/mix.wav"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /The folder for the output file is not a directory: .*one\.wav/);
  assert.equal(result.stdout, "");
});

test("CLI plan mode does not require a writable destination", (t) => {
  const result = run(t, ["one.wav", "-o", "missing-folder/mix.wav", "--plan"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Need at least two songs/);
  assert.equal(result.stdout, "");
});

// Hard links to the output file are reported in the order they are found, without invoking ffmpeg.
for (const [args, found] of [
  [[], ["top"]],
  [["--recursive"], ["1a", "2a", "1b", "2b", "two", "deep", "ten", "top"]],
  [["-r"], ["1a", "2a", "1b", "2b", "two", "deep", "ten", "top"]],
]) {
  test(`CLI ${args[0] || "without --recursive"} finds ${found.join(", ")}`, (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "segue cli "));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const out = path.join(cwd, "mix.wav"), music = path.join(cwd, "music");
    writeFileSync(out, "old-mix-bytes");
    for (const file of ["top.wav", "Disc 10/ten.wav", "Disc 2/two.wav", "Disc 10/extra/deep.wav", "Disc 2/cover.jpg",
      // Names that differ only by an accent must not mix the songs of the two folders.
      "Cafe/1a.wav", "Cafe/2a.wav", "Café/1b.wav", "Café/2b.wav"]) {
      mkdirSync(path.dirname(path.join(music, file)), { recursive: true });
      linkSync(out, path.join(music, file));
    }
    const result = spawnSync(process.execPath, [cli, music, "-o", out, ...args], { cwd, encoding: "utf8" });
    assert.ifError(result.error);
    assert.deepEqual([...result.stdout.matchAll(/Leaving out (\w+)\.wav/g)].map((m) => m[1]), found);
    assert.match(result.stderr, /Need at least two songs/);
  });
}
