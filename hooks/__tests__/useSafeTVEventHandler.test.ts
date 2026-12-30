/**
 * @jest-environment jsdom
 */
/**
 * Web 大屏方向键焦点桥接回归（v2.8.1）：
 * 焦点从列表底部向上进入设置页「添加源」输入框后，ArrowUp 必须继续向上移动焦点，
 * 不能被「正在输入」判断吞掉；ArrowLeft/Right 仍保留给输入框内移动光标。
 */
import React from "react";
import { Platform } from "react-native";
import renderer, { act } from "react-test-renderer";
import { useSafeTVEventHandler } from "../useSafeTVEventHandler";

Object.defineProperty(Platform, "OS", { value: "web", configurable: true });

const makeElement = (tag: "button" | "input", top: number, left = 0): HTMLElement => {
  const el = document.createElement(tag);
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width: 120,
      height: 40,
      right: left + 120,
      bottom: top + 40,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  el.getClientRects = () =>
    ({ length: 1, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
  document.body.appendChild(el);
  return el;
};

const pressArrow = (target: HTMLElement, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe("大屏方向键焦点导航", () => {
  let topButton: HTMLElement;
  let sourceInput: HTMLInputElement;
  let bottomButton: HTMLElement;
  let tree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    document.body.innerHTML = "";
    topButton = makeElement("button", 0);
    sourceInput = makeElement("input", 100) as HTMLInputElement;
    bottomButton = makeElement("button", 200);

    const Harness = () => {
      useSafeTVEventHandler(() => {});
      return null;
    };
    act(() => {
      tree = renderer.create(React.createElement(Harness));
    });
  });

  afterEach(() => {
    if (tree) act(() => tree!.unmount());
    tree = null;
    document.body.innerHTML = "";
  });

  it("从列表底部向上到「添加源」输入框后仍可继续向上移动焦点", () => {
    bottomButton.focus();
    expect(document.activeElement).toBe(bottomButton);

    const firstUp = pressArrow(bottomButton, "ArrowUp");
    expect(firstUp.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(sourceInput);

    // 核心回归：输入框获得焦点时按上键不能卡在此处
    const secondUp = pressArrow(sourceInput, "ArrowUp");
    expect(secondUp.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(topButton);
  });

  it("输入框内左右键仍留给光标移动，不触发焦点跳转", () => {
    sourceInput.focus();
    const left = pressArrow(sourceInput, "ArrowLeft");
    expect(left.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(sourceInput);

    const right = pressArrow(sourceInput, "ArrowRight");
    expect(right.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(sourceInput);
  });
});
