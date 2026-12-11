// @vitest-environment jsdom

import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@forge/bridge", () => ({ invoke: vi.fn(async () => ({ controls: [] })) }));

import { ContractWorkflow } from "./ContractWorkflow";

afterEach(cleanup);

describe("rendered product framing", () => {
  test("contract changes are framed as vendor-obligation operational change, not generic contract intake", () => {
    window.localStorage.clear();
    render(<ContractWorkflow onChanged={() => {}} />);

    expect(screen.getByText(/Vendor obligation change/i)).toBeTruthy();
    expect(screen.getByText(/What has changed in our vendor obligations, and what needs attention\?/i)).toBeTruthy();
    expect(screen.getByText(/Contract changes have consequences/i)).toBeTruthy();
    expect(screen.getByText(/stale evidence/i)).toBeTruthy();
    expect(screen.queryByText(/AI contract summariser/i)).toBeNull();
  });
});
