export function renderMomentoIcon(jsx, key = "mo-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 64 64",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", { width: "64", height: "64", rx: "14", fill: "#0E0F1A" }, "bg"),
      jsx("g", {
        transform: "translate(6 6.4) scale(.8)",
        children: [
          jsx("path", {
            d: "M48 29 L31 12 L11 32 L31 52 L48 35",
            fill: "none",
            stroke: "#F4F2EC",
            strokeWidth: "6",
            strokeLinecap: "round",
            strokeLinejoin: "round",
          }, "p"),
          jsx("circle", { cx: "31", cy: "12", r: "8", fill: "#F4F2EC" }, "c1"),
          jsx("circle", { cx: "11", cy: "32", r: "8", fill: "#F4F2EC" }, "c2"),
          jsx("circle", { cx: "31", cy: "52", r: "8", fill: "#F4F2EC" }, "c3"),
          jsx("circle", { cx: "50", cy: "32", r: "12", fill: "#FF5C39" }, "c4"),
        ],
      }, "g"),
    ],
  }, key);
}

export function renderT3Icon(jsx, key = "t3-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 16 16",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M2.25 4.25h5.25M4.875 4.25v7.5M9.25 4.75c.6-.55 1.4-.8 2.2-.8 1.25 0 2.15.65 2.15 1.65 0 .85-.55 1.4-1.35 1.65.95.2 1.55.85 1.55 1.8 0 1.2-1 2.05-2.45 2.05-.9 0-1.7-.3-2.25-.9",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.65",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }, "p"),
  }, key);
}
