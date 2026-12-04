# Studio Rules

1. Never overwrite the Director's assets. Originals stay in `assets/incoming/` untouched.
2. Never expose API keys, keystores or credentials. Use GitHub Secrets.
3. No unlicensed third-party assets. Every non-original asset needs a recorded licence.
4. Keep every feature modular.
5. Document important decisions in `docs/decisions/`.
6. Use Git for checkpoints: one branch per stage, tag on approval.
7. Never pass a major approval gate without the Director's explicit approval.
8. Working and testable beats impressive documentation.
9. Never claim agents run in the background. They run only when invoked.
10. State technical limitations honestly.
11. Never develop a whole game in one operation. Every stage follows:
    PLAN, BUILD, INTEGRATE, TEST, REPORT BUGS, FIX, RETEST, APPROVAL.
12. Code written by AI is not "done". A feature is done only when its acceptance criteria are met by real tests and the Director approves.
