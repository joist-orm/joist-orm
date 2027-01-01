module.exports = {
  branches: ["release"],
  plugins: [
    // Temporary: keep the next stable release at 2.6.0. By default, the breaking-change footer in #2234 would
    // make semantic-release publish 3.0.0. Remove `releaseRules` after 2.6.0 ships, because this rule also
    // publishes any later breaking change as a minor release.
    ["@semantic-release/commit-analyzer", { releaseRules: [{ breaking: true, release: "minor" }] }],
    "@semantic-release/release-notes-generator",
    "@semantic-release/changelog",
    [
      "@semantic-release/exec",
      {
        prepareCmd: "yarn workspaces foreach -v --all version ${nextRelease.version}",
        publishCmd: "yarn workspaces foreach -v --all --no-private npm publish --tolerate-republish",
      },
    ],
    "@semantic-release/github",
    [
      "@semantic-release/git",
      { assets: ["CHANGELOG.md", "package.json", "packages/*/package.json", "packages/*/plugins/package.json"] },
    ],
  ],
};
