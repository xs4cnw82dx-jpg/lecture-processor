# Courses on Lecture Processor

The library at `/physio/elearning`, the editor, translation tools, learner pages and results are part of Lecture Processor. Existing course links and printed QR codes use the host where the course was created. Keep these paths and their query parameters working. The link to the separate Academy site in the library is for people starting a new Academy course.

| Address | Purpose |
| --- | --- |
| `/physio/elearning` | Course library |
| `/physio/elearning/<id>/edit` | Course editor |
| `/physio/elearning/<id>/responses` | Course results |
| `/elearning/p/<token>` | Published learner link |
| `/elearning/translate/<token>` | Invitation to translate a course |

## Maintaining the course tools

- The routes live in `lecture_processor/blueprints/elearning.py`. The service, model, repository and client files used here all ship with this repository. No other project is needed to install, test or deploy them.
- Stored courses can refer directly to the images under `static/images/xped/`. Preserve those paths even if an image has no current template reference.
- Some course modules, text catalogs and storage settings still have historical Academy names. The model uses the catalogs for feedback text. Existing links, media counters and stored records rely on stable names and formats. Keep that compatibility when renaming internal code.
- Change the current application's assets through `scripts/js_asset_manifest.mjs`, rebuild them with `npm run build:assets` and check them with `npm run check:assets`. Changes here stay local to Lecture Processor. Publish Academy changes through its own project.

## Verifying a change

Follow [local setup](../README.md#local-development) first. Use the isolated runner for Python tests. For the browser suites, install the browser engines once with `npm run e2e:install`, then run the checks from the repository root.

```sh
.venv/bin/python scripts/run_pytest_isolated.py -q
npm run test:client-goals
USE_MINIFIED_JS_ASSETS=1 npx playwright test --project=lectureprocessor-webkit
USE_MINIFIED_JS_ASSETS=1 npx playwright test --project=lectureprocessor 'e2e/xped-.*spec.js'
```

The browser tests use the isolated preview with synthetic people and courses. Check keyboard, touch and mouse input when editing menus or dialogs. Test edits, expiry, link replacement, access restrictions, deletion and exports with synthetic data. Keep private links and user records out of logs, fixtures and screenshots.
