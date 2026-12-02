// Aggregator: re-exports every per-feature RPC contract. Do not add contracts here.
// Add them to the stream's own file in shared/actions/ (see PARALLEL-WORK.md). Streams
// never edit this file because their file is already listed.
export * from "./actions/scope";
export * from "./actions/editing";
export * from "./actions/media";
export * from "./actions/export";
export * from "./actions/capabilities";
export * from "./actions/timeline";
export * from "./actions/clips";
export * from "./actions/visual";
export * from "./actions/animation";
export * from "./actions/audio";
export * from "./actions/text";
export * from "./actions/project";
export * from "./actions/captions";
