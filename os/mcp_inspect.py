"""Discover a local MCP server's tools without invoking them."""
import asyncio
import json
import sys

from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client


async def inspect(url):
    async with streamablehttp_client(url) as (reader, writer, _):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            page = await session.list_tools()
            return {"tools": [tool.name for tool in page.tools], "more": bool(page.nextCursor)}


if __name__ == "__main__":
    print(json.dumps(asyncio.run(inspect(sys.argv[1]))))
