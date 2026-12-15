// Stands in for gsap, whose licence is not an open-source one. The editor's motion-path panel only
// stores and reads path points through the module that imports it; nothing animates with gsap.
const absent = (): never => {
  throw new Error("This editor does not include that animation library.");
};

export default { registerPlugin: (): void => undefined, timeline: absent };
export const MotionPathPlugin = {};
