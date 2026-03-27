const path = require("path");
const { createApp } = require("./appFactory");

const port = Number(process.env.PORT || 3000);
const dataDir = process.env.TRUECOACH_DATA_DIR || path.join(process.cwd(), "data");

const app = createApp({ dataDir });

app.listen(port, () => {
  console.log(`TrueCoach extractor running on http://localhost:${port}`);
});
