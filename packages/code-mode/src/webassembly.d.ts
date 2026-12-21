// Minimal ambient WebAssembly types for Node.js so packages/code-mode does not pull DOM globals into scope.
declare namespace WebAssembly {
  // oxlint-disable-next-line typescript/no-empty-object-type -- Matches lib.dom.d.ts WebAssembly.Module for declaration merging.
  interface Module {}

  function compile(bytes: ArrayBufferView | ArrayBuffer): Promise<Module>;
}
