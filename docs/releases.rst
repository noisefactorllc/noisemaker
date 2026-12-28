.. _releases:

Release Process
===============

Noisemaker is a monorepo with three release tracks: Python, JavaScript, and Shaders. The ``pyproject.toml`` and ``package.json`` files define the project version as a ``MAJOR.MINOR`` string. Never write patch numbers by hand. CI computes them for every release from the existing git tags.

Versioning
----------

Noisemaker follows a **Living Version** scheme for in-repo metadata combined with **tag-on-commit** for the shader track:

- In-repo metadata (``pyproject.toml``, ``package.json``, ``js/bin/noisemaker-js``, ``docs/conf.py``) carries **only** ``MAJOR.MINOR``. You never see a ``PATCH`` segment in source, and you never see a ``-SNAPSHOT`` / ``.dev0`` suffix.
- Humans only edit the metadata when crossing a minor (``1.0`` → ``1.1``) or major (``1.x`` → ``2.0``) boundary.
- Every qualifying push to ``main`` is a shader release. CI computes the next patch as ``max existing vMAJOR.MINOR.* tag + 1``, or ``0`` if no matching tag exists. CI builds, deploys, and creates the ``vMAJOR.MINOR.PATCH`` annotated tag automatically.

For any given commit on ``main``, the resulting release has a concrete patch version derived from history.

Workflows
---------

Python (``python.yml``)
^^^^^^^^^^^^^^^^^^^^^^^

Runs for pushes to ``main``, ``scene-graph`` and ``2.x`` and pull requests to ``main`` that change ``noisemaker/``, ``pyproject.toml`` or related files.

- **Verify only** -- tests (pytest across Python 3.11-3.13 on Linux/macOS/Windows), lint (black, ruff), and type-check (mypy).
- No publishing step. Python releases are repo-only for now.

JavaScript (``js.yml``)
^^^^^^^^^^^^^^^^^^^^^^^^

Runs for pushes to ``main``, ``scene-graph`` and ``2.x`` and pull requests to ``main`` that change ``js/``, ``scripts/``, shader sources or other watched paths.

- **PR / push**: lint (ESLint) and tests run in parallel.
- **Push to main** (after tests pass): builds browser bundles (``noisemaker.bundle.js``, ``.min.js``, ``.esm.js``, ``.cjs``) and a CLI bundle. It builds standalone executables for Linux x64, macOS arm64, and Windows x64.
- **No release**: these builds verify the commit and keep their outputs as workflow artifacts for seven days. The tagged release publishes the JS bundles and executables.

Shaders (``shaders.yml``)
^^^^^^^^^^^^^^^^^^^^^^^^^^

Runs for qualifying pushes to ``main`` and ``scene-graph``, pull requests to ``main``, and ``shaders-v*`` tags. Only the ``main`` branch publishes a stable shader release.

- **PR / push**: CPU-only verification that changed dual-language shader sources
  carry current cross-backend parity attestations, DSL language tests,
  Playwright render tests (WebGL2), and structure tests.
- **Push to main** (after tests pass): builds shader bundles and packages them as ``noisemaker-shaders.tar.gz`` for the automatically created GitHub release. It then delegates the release to the platform release infrastructure.
- **Automated release** (delegated): the platform workflow performs these steps:

  1. Checks out noisemaker at the pushed commit.
  2. Reads ``MAJOR.MINOR`` from ``pyproject.toml``.
  3. Computes the next patch from existing ``v*`` tags.
  4. Rebuilds the shader bundles.
  5. Deploys them to the CDN origin at ``/MAJOR.MINOR.PATCH/``.
  6. Atomically updates the rolling ``/MAJOR/`` and ``/MAJOR.MINOR/`` symlinks to the new patch directory.
  7. Creates the ``vMAJOR.MINOR.PATCH`` annotated tag.
  8. Pushes the tag to this repository.
- **Demo site deploy**: each qualifying push also builds and syncs the noisemaker.graphics demo site, which is separate from the shader CDN.

CI creates the tag after a successful release.

2.x shaders (``shaders-2x.yml``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Qualifying pushes to ``2.x`` run CPU tests, a software WebGL2 compile check and a documentation build. After these checks pass, a deep run tests the branch head on GPUs. An active or queued deep run can cover several pushes. The workflow checks for a newer head when the run finishes.

A prerelease requires a separate dispatch naming a commit on ``2.x`` that contains ``main``. Both the JavaScript and Shaders 2.x push runs must have passed on that commit. The workflow can reuse successful deep checks for the same commit and always runs the prerelease checks. A successful release publishes an immutable ``/2.0.0-pre.N/`` directory. The rolling aliases stay unchanged.

Tagged release (``release.yml``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Release tags matching ``v*`` trigger this workflow. The workflow excludes ``v*-pre.*``, so a 2.x prerelease tag creates no GitHub release.

- Builds all artifacts in parallel: JS browser bundles, CLI bundle, standalone executables (Linux/macOS/Windows), and shader bundles.
- Creates a GitHub release with auto-generated notes and attaches all artifacts.

Downstream notifications
^^^^^^^^^^^^^^^^^^^^^^^^

- ``downstream.yml`` checks for a 1.x tree on ``main`` and sends a notification for qualifying changes to shaders, shader demos or the Shade MCP integration.
- ``downstream-2x.yml`` sends a notification for pushes to ``2.x`` that change ``shaders/src/``.

Both workflows exclude Markdown files and run only on pushes.

CDN Versioning
--------------

For a 2.x prerelease, use the full published version in the CDN path, replacing ``N`` in ``https://shaders.noisedeck.app/2.0.0-pre.N/`` with the release number. Use the same base URL for the core module and effects.

Each stable release has its own immutable ``/MAJOR.MINOR.PATCH/`` directory.
For a stable series the CDN also provides two rolling aliases.

- ``/MAJOR/`` follows minor and patch releases within that major version.
- ``/MAJOR.MINOR/`` follows patches within that minor version.

Use the exact version for reproducible builds. See :doc:`shaders/integration`
for an example that loads a 2.x prerelease.

Release Artifacts
-----------------

.. list-table::
   :header-rows: 1
   :widths: 30 25 20

   * - Artifact
     - Format
     - Included in
   * - Browser bundles
     - ``.bundle.js``, ``.min.js``, ``.esm.js``, ``.cjs``
     - Tagged
   * - CLI bundle
     - built via ``build:cli``
     - Tagged
   * - Standalone CLI (Linux x64)
     - ``.tar.gz``
     - Tagged
   * - Standalone CLI (macOS arm64)
     - ``.tar.gz``
     - Tagged
   * - Standalone CLI (Windows x64)
     - ``.zip``
     - Tagged
   * - Shader bundle
     - ``.tar.gz``
     - Tagged
   * - Shader bundle (on CDN)
     - directory tree
     - Successful stable releases and 2.x prereleases

Release Cadence
---------------

- **Python**: repo-only (CI verification). No published packages yet.
- **JavaScript**: bundles and executables ship only in tagged releases.
- A qualifying push to ``main`` publishes a stable shader release after verification. On ``2.x``, a push starts verification and only a prerelease dispatch can publish a shader build.
- **Minor and major bumps**: a human initiates these with a commit that edits ``MAJOR.MINOR`` in metadata. The next automated release produces ``.0`` of the new series. For example, changing ``1.0`` to ``1.1`` produces ``v1.1.0``. Changing ``1.9`` to ``2.0`` produces ``v2.0.0``. The workflow never applies patches to older series.
