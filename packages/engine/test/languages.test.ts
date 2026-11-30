import { describe, it, expect } from "vitest";
import { buildGraph, indexFile } from "../src/index.js";

describe("multi-language indexing (Go, Rust, Java)", () => {
  it("indexes Go functions, receiver methods, structs, exported visibility, and calls", async () => {
    const go = `package main

import "fmt"

type Server struct {
  port int
}

func (s *Server) Start(addr string) error {
  fmt.Println(addr)
  return boot(addr)
}

func boot(addr string) error {
  return nil
}
`;
    const units = await indexFile({ path: "cmd/server.go", source: go, lang: "go" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));
    expect(byName["Server"]).toMatchObject({ kind: "class", exported: true });
    expect(byName["Server.Start"]).toMatchObject({ kind: "method", exported: true });
    expect(byName["Server.Start"]!.calls).toContain("boot");
    expect(byName["boot"]).toMatchObject({ kind: "function", exported: false });

    const g = buildGraph(units);
    expect(g.calleesOf("cmd/server.go#Server.Start").map((u) => u.id)).toEqual(["cmd/server.go#boot"]);
  });

  it("indexes Rust functions, structs, impl methods, pub visibility, and calls", async () => {
    const rs = `pub struct Store {
  count: usize,
}

impl Store {
  pub fn save(&self, id: &str) -> bool {
    validate(id)
  }
}

fn validate(id: &str) -> bool {
  !id.is_empty()
}
`;
    const units = await indexFile({ path: "src/store.rs", source: rs, lang: "rust" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));
    expect(byName["Store"]).toMatchObject({ kind: "class", exported: true });
    expect(byName["Store.save"]).toMatchObject({ kind: "method", exported: true });
    expect(byName["Store.save"]!.calls).toContain("validate");
    expect(byName["validate"]).toMatchObject({ kind: "function", exported: false });
  });

  it("indexes Java classes, methods, visibility, and calls", async () => {
    const java = `package com.example;

public class OrderService {
  public void checkout(String orderId) {
    saveOrder(orderId);
  }

  private void saveOrder(String id) {
  }
}
`;
    const units = await indexFile({ path: "src/OrderService.java", source: java, lang: "java" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));
    expect(byName["OrderService"]).toMatchObject({ kind: "class", exported: true });
    expect(byName["OrderService.checkout"]).toMatchObject({ kind: "method", exported: true });
    expect(byName["OrderService.checkout"]!.calls).toContain("saveOrder");
    expect(byName["OrderService.saveOrder"]).toMatchObject({ kind: "method", exported: false });
  });
});
