# Check-weather

Weather dashboard on a 1080p (16:9) TV. Setup, data sources and the test page are in `README.md`.

## Layout changes
User rule, 2027-01-02: show screenshots to the user before you merge a change to the look of the dashboard.
1. For a new layout or a large change, show a sketch first. Build it after the user agrees.
2. Run `npm start` and open the test page `/demo/` at 1920x1080. If you changed `docs/index.html`, run `npm run demo:build` first.
3. Take a screenshot of each state that the change can affect. Always include the normal state (no rain, no warning) and the most severe state.
4. Send the screenshots to the user and wait for the answer. Then merge.

- This applies to layout, colors, text size and pop-ups. It does not apply to changes that do not show on the screen.
- If you cannot take a screenshot, say so. Do not replace it with a description.
- If the test page no longer exists, use simulated data on the local server. Never show a false warning on the production dashboard.
