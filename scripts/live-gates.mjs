// Optional maintainer coverage status only. No credentials or network requests are loaded.
console.log(
  'NOT RUN: this repository does not drive live Auth0/Cognito and XKOVA journeys. Use your own sandbox resources and docs/optional-live-testing.md.',
);
console.log(
  'Live tests are optional maintenance checks, not release gates. This command reports status; it does not run a live driver.',
);
process.exitCode = 2;
