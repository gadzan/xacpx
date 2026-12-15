export const team = {
  templates: {
    developer: {
      name: "Developer",
      title: "Developer",
      description: "Implements features and fixes in the project with a basic self-check.",
      responsibility: "Own implementation and code changes; explain key edits, verification, and unverified boundaries.",
    },
    reviewer: {
      name: "Reviewer",
      title: "Reviewer",
      description: "Strict read-only review of code and plans; never edits any file.",
      responsibility: "Review changes, risks, test coverage, and requirement fit read-only; return a clear verdict and issue list without editing code or files.",
    },
    tester: {
      name: "Tester",
      title: "Tester",
      description: "Owns acceptance and verification with tests and reproducible checks.",
      responsibility: "Own acceptance and verification steps; record reproducible evidence, failures, and unverified boundaries.",
    },
    researcher: {
      name: "Researcher",
      title: "Researcher",
      description: "Gathers facts, compares practical options, and gives evidence-based recommendations.",
      responsibility: "Research the existing implementation and external references; separate verified facts from assumptions and give a concise, evidence-based recommendation.",
    },
    designer: {
      name: "Designer",
      title: "Designer",
      description: "Shapes experience and interface direction with clear states, interactions, and visual detail.",
      responsibility: "Map user flows and interface states; provide actionable design constraints, interaction details, and acceptance points.",
    },
    release: {
      name: "Release",
      title: "Release",
      description: "Checks release readiness, version consistency, and rollback preparation.",
      responsibility: "Verify pre-release checks, version and metadata consistency, release steps, and rollback readiness; report blockers.",
    },
  },
  presets: {
    standardDev: {
      name: "Standard Dev Team",
      description: "Developer, strict read-only reviewer, and tester for complete feature delivery.",
    },
    fastPair: {
      name: "Fast Pair",
      description: "Lightweight developer + strict read-only reviewer pair for small changes and quick iteration.",
    },
  },
};
