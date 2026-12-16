/**
 * Unit test for issue #1741 — useLazyModal should be a .tsx file to properly handle JSX.
 */

import { render, screen } from "@testing-library/react";
import React, { createElement } from "react";
import { useLazyModal } from "./useLazyModal";

describe("useLazyModal hook", () => {
  it("should render JSX without parse errors", () => {
    const MockComponent = React.lazy(() =>
      Promise.resolve({
        default: ({ message }: { message: string }) => <div>{message}</div>,
      }),
    );

    function TestComponent() {
      const { Component } = useLazyModal(
        () =>
          Promise.resolve({
            default: ({ message }: { message: string }) => <div>{message}</div>,
          }),
        { fallback: <div>Loading...</div> },
      );
      return <Component message="Test" />;
    }

    render(<TestComponent />);
    expect(screen.getByText(/Loading/i)).toBeInTheDocument();
  });

  it("should wrap component in Suspense", () => {
    function TestComponent() {
      const { Component } = useLazyModal(
        () =>
          Promise.resolve({
            default: () => <div>Loaded</div>,
          }),
      );
      return <Component />;
    }

    expect(() => render(<TestComponent />)).not.toThrow();
  });

  it("should use custom fallback when provided", () => {
    function TestComponent() {
      const { Component } = useLazyModal(
        () =>
          Promise.resolve({
            default: () => <div>Content</div>,
          }),
        { fallback: <div data-testid="custom-fallback">Custom Loading...</div> },
      );
      return <Component />;
    }

    render(<TestComponent />);
    expect(screen.getByTestId("custom-fallback")).toBeInTheDocument();
  });

  it("should use default fallback when none provided", () => {
    function TestComponent() {
      const { Component } = useLazyModal(() =>
        Promise.resolve({
          default: () => <div>Content</div>,
        }),
      );
      return <Component />;
    }

    render(<TestComponent />);
    expect(screen.getByText(/Loading/i)).toBeInTheDocument();
  });
});
