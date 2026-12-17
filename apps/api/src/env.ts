import { config } from "dotenv";

// .env лежит в корне монорепо
config({ path: new URL("../../../.env", import.meta.url).pathname, quiet: true });
