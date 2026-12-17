import { render } from "@testing-library/react";
import MaintenanceBypass from "@/components/MaintenanceBypass";

describe("MaintenanceBypass (#1816)", () => {
  it("never writes the bypass cookie from the browser", () => {
    const setCookie = jest.spyOn(document, "cookie", "set");
    render(<MaintenanceBypass />);
    expect(setCookie).not.toHaveBeenCalled();
    setCookie.mockRestore();
  });
});
