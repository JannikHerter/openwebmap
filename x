$ pnpm lint && node scripts/dev/check.ts
$ biome check .
scripts/dev/test/wait.test.ts:274:27 lint/style/useTemplate  FIXABLE  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  i Template literals are preferred over string concatenation.
  
    272 │   it("with --new, follows a symlinked log to its file", async () => {
    273 │     const target = join(tmp, "run-1.log");
  > 274 │     writeFileSync(target, "x".repeat(200) + "\n");
        │                           ^^^^^^^^^^^^^^^^^^^^^^
    275 │     symlinkSync(target, log());
    276 │     const waiting = run("wait-log.sh", [
  
  i Template literals are easier to read than a chain of + operators and quotes, and they avoid mistakes with spaces and escaped quotes.
  
  i Unsafe fix: Use a template literal.
  
    272 272 │     it("with --new, follows a symlinked log to its file", async () => {
    273 273 │       const target = join(tmp, "run-1.log");
    274     │ - ····writeFileSync(target,·"x".repeat(200)·+·"\n");
        274 │ + ····writeFileSync(target,·`${"x".repeat(200)}\n`);
    275 275 │       symlinkSync(target, log());
    276 276 │       const waiting = run("wait-log.sh", [
  

scripts/data/test/transit-feeds.test.ts format ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  × Formatter would have printed the following content:
  
    519 519 │       list({ id: "e", url: sparql });
    520 520 │       const question = await asks();
    521     │ - ····expect(decodeURIComponent(question.replaceAll("+",·"·"))).toContain("<https://data.example/set/1>");
        521 │ + ····expect(decodeURIComponent(question.replaceAll("+",·"·"))).toContain(
        522 │ + ······"<https://data.example/set/1>",
        523 │ + ····);
    522 524 │       files[question] = zips(`${host}/new.zip`);
    523 525 │       expect((await run(["download"])).out).toContain("1 up to date, 0 failed");
  

Checked 1262 files in 1949ms. No fixes applied.
Found 1 error.
Found 1 info.
check ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  × Some errors were emitted while running checks.
  

[ELIFECYCLE] Command failed with exit code 1.
[ELIFECYCLE] Command failed with exit code 1.
