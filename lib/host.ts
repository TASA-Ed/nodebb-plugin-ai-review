import type { HostModules, NodeBBHost } from "./types.js";

const host = (globalThis as typeof globalThis & { nodebb?: NodeBBHost }).nodebb;
if (!host?.require) {
  throw new Error("AI Review requires NodeBB 4.16.9+ and nodebb.require");
}
const paths: Partial<Record<keyof HostModules, string>> = {
  db: "database",
  routeHelpers: "routes/helpers",
  socketIO: "socket.io",
  socketAdmin: "socket.io/admin",
  socketPlugins: "socket.io/plugins"
};
function load<K extends keyof HostModules>(name: K): HostModules[K] {
  return host!.require(
    name === "nconf" || name === "winston" ? name : `./src/${paths[name] || name}`
  ) as HostModules[K];
}
export const db = load("db");
export const cache = load("cache");
export const meta = load("meta");
export const user = load("user");
export const groups = load("groups");
export const categories = load("categories");
export const topics = load("topics");
export const posts = load("posts");
export const privileges = load("privileges");
export const notifications = load("notifications");
export const routeHelpers = load("routeHelpers");
export const middleware = load("middleware");
export const helpers = load("helpers");
export const socketIO = load("socketIO");
export const socketAdmin = load("socketAdmin");
export const socketPlugins = load("socketPlugins");
export const nconf = load("nconf");
export const winston = load("winston");
