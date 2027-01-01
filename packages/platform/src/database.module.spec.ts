import { Logger } from '@nestjs/common';
import { createPool } from './database.module.js';

describe('createPool', () => {
  it('survives an idle-client error instead of crashing the process', async () => {
    const pool = createPool('postgres://u:p@localhost:1/none');
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(() => pool.emit('error', new Error('terminating connection'))).not.toThrow();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('terminating connection'));
    error.mockRestore();
    await pool.end();
  });
});
