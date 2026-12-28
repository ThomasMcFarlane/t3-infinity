// Observe deliveries, not scheduling. Group by registration stack. Keep the
// per-frame cost out of the measured page once a callback has a stable identity.
(() => {
  const counts = Object.create(null);
  const ids = new WeakMap();
  let recording = false;
  function instrument(type, callback) {
    if (typeof callback !== "function") return callback;
    let sources = ids.get(callback);
    if (!sources) ids.set(callback, sources = {});
    const source = sources[type] ??= type + " " + new Error().stack.split("\n").slice(3,6).join(" ").replaceAll(location.origin,"");
    counts[source] ??= 0;
    return function (...args) {
      if (recording) counts[source]++;
      return Reflect.apply(callback, this, args);
    };
  }
  for (const name of ["MutationObserver","ResizeObserver"]) {
    window[name] = class extends window[name] {
      constructor(callback) {
        super(instrument(name, callback));
      }
    };
  }
  for (const name of ["requestAnimationFrame","setInterval","setTimeout"]) {
    const original = window[name];
    window[name] = function (callback, ...args) {
      return original.call(this, instrument(name, callback), ...args);
    };
  }
  let renderer = 0;
  counts.reactCommit = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber:true, inject(){return ++renderer},
    onCommitFiberRoot(){if(recording)counts.reactCommit++},
    onCommitFiberUnmount(){},onPostCommitFiberRoot(){},checkDCE(){}
  };
  window.measureCallbacks = active => {
    recording = active;
    return {...counts};
  };
})();
