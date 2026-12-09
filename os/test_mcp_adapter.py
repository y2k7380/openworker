import asyncio
import json
import os
from pathlib import Path
import sys

import pytest
import uvicorn
from mcp.server.fastmcp import FastMCP


@pytest.mark.asyncio
async def test_approved_discovery_lists_tools_without_invoking_them(tmp_path):
    mcp = FastMCP("fixture", stateless_http=True)
    calls = []

    @mcp.tool()
    def lookup() -> str:
        calls.append("lookup")
        return "ok"

    ready = asyncio.Event()

    class Server(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            ready.set()

    server = Server(uvicorn.Config(mcp.streamable_http_app(), host="127.0.0.1", port=0, log_level="error"))
    serving = asyncio.create_task(server.serve())
    try:
        await asyncio.wait_for(ready.wait(), 10)
        port = server.servers[0].sockets[0].getsockname()[1]
        env = {**os.environ, "OPENWORKER_OS_HOME": str(tmp_path / "state"),
               "OWOS_MCP_URL": f"http://127.0.0.1:{port}/mcp", "OWOS_PYTHON": sys.executable}

        async def cli(script, *args):
            proc = await asyncio.create_subprocess_exec(
                "node", Path(__file__).with_name(script + ".mjs"), *args,
                env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            out, err = await asyncio.wait_for(proc.communicate(), 30)
            assert proc.returncode == 0, err.decode()
            return out.decode().strip()

        task = await cli("worker", "submit", "Discover local tools")
        action = tmp_path / "action.json"
        action.write_text('{"kind":"mcp.inspect"}')
        proposed = json.loads(await cli("computer", "propose", task, str(tmp_path), str(action)))
        result = json.loads(await cli("computer", "run", proposed["proposal"]["id"], proposed["approvalDigest"]))
        assert result["result"]["report"] == {"tools": ["lookup"], "more": False}
        assert calls == []
    finally:
        server.should_exit = True
        await asyncio.wait_for(serving, 10)
