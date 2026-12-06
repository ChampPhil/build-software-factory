import { describe, expect, it } from "vitest";
import { testCommandDropsTests } from "../src/commands/tests-gate.js";

/** One subset command and one full-suite command per runner. */
const CASES: ReadonlyArray<{
  runner: string;
  subsets: readonly string[];
  full: readonly string[];
}> = [
  {
    runner: "pytest",
    subsets: [
      "pytest -k smoke",
      "pytest -m 'not slow'",
      "python -m pytest -m slow",
      "pytest --deselect tests/test_a.py::t",
      "pytest --ignore=tests/unit",
      "pytest --ignore-glob='tests/*'",
    ],
    full: ["pytest", "python -m pytest -q tests", "python -m coverage run -m pytest", "pytest --ignore=node_modules"],
  },
  {
    runner: "jest",
    subsets: [
      "npx jest -t 'adds'",
      "jest --testNamePattern adds",
      "jest --testPathPatterns src/a",
      "jest --onlyChanged",
      "jest src/foo",
    ],
    full: ["npx jest", "jest --ci --coverage", "jest --config jest.config.js --maxWorkers=2 2>&1"],
  },
  {
    runner: "vitest",
    subsets: ["vitest run -t adds", "vitest run --changed", "vitest run src/foo", "npx vitest run --testNamePattern x"],
    full: ["vitest run", "npx vitest run --coverage", "vitest run --reporter verbose"],
  },
  {
    runner: "go test",
    subsets: ["go test -run TestA ./...", "go test -skip TestB ./...", "go test -short ./..."],
    full: ["go test ./...", "go test -race -count=1 ./..."],
  },
  {
    runner: "cargo test",
    subsets: ["cargo test parser", "cargo test -- --skip slow", "cargo test -- --exact tests::a", "cargo test --workspace -- parse"],
    full: ["cargo test", "cargo test --workspace --no-fail-fast", "cargo test -p mycrate --release"],
  },
  {
    runner: "rspec",
    subsets: ["bundle exec rspec -e adds", "rspec --tag fast", "rspec --only-failures"],
    full: ["bundle exec rspec", "rspec --format documentation"],
  },
  {
    runner: "maven",
    subsets: ["mvn test -Dtest=FooTest", "./mvnw verify -Dgroups=fast", "mvn test -DexcludedGroups=slow"],
    full: ["mvn test", "./mvnw -B verify"],
  },
  {
    runner: "gradle",
    subsets: ["./gradlew test --tests com.a.FooTest", "gradle test --tests '*Foo*'"],
    full: ["./gradlew test", "gradle check --no-daemon"],
  },
  {
    runner: "dotnet test",
    subsets: ["dotnet test --filter Category=Unit", "dotnet test Foo.sln --filter FullyQualifiedName~A"],
    full: ["dotnet test", "dotnet test Foo.sln --no-build"],
  },
  {
    runner: "phpunit",
    subsets: ["vendor/bin/phpunit --filter testA", "phpunit --group fast", "phpunit --exclude-group slow"],
    full: ["vendor/bin/phpunit", "phpunit --colors=always tests"],
  },
  {
    runner: "mocha",
    subsets: ["mocha --grep adds", "mocha --fgrep adds", "mocha --grep slow --invert"],
    full: ["mocha", "npx mocha 'test/**/*.js'"],
  },
  {
    runner: "minitest",
    subsets: [
      "ruby -Itest test/a_test.rb -n test_adds",
      "bin/rails test -e test_slow",
      "bundle exec rake test N=/adds/",
      "rake test X=/slow/",
    ],
    full: ["bin/rails test", "bundle exec rake test", "ruby -Itest test/a_test.rb"],
  },
  {
    runner: "mix test",
    subsets: ["mix test --only integration", "mix test --exclude slow", "mix test test/a_test.exs:12"],
    full: ["mix test", "mix test --trace", "mix test test/a_test.exs"],
  },
];

describe("subset selectors per runner", () => {
  for (const c of CASES) {
    it(`${c.runner}: flags every subset command`, () => {
      for (const command of c.subsets) {
        expect(testCommandDropsTests(command), command).not.toBeNull();
      }
    });
    it(`${c.runner}: does not flag the full suite`, () => {
      for (const command of c.full) {
        expect(testCommandDropsTests(command), command).toBeNull();
      }
    });
  }

  it("names the runner and the selector", () => {
    expect(testCommandDropsTests("go test -run TestA ./...")).toMatch(/go test subset \(`-run`\)/);
    expect(testCommandDropsTests("cargo test parser")).toMatch(/cargo test subset \(name filter `parser`\)/);
  });

  it("reads a subset after any step of a chained command", () => {
    expect(testCommandDropsTests("npm ci && mvn test -Dtest=FooTest")).toMatch(/maven/);
    expect(testCommandDropsTests("npm ci && mvn test")).toBeNull();
  });
});
