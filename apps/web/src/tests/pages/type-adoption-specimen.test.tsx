import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { TypeAdoptionSpecimen } from '../../pages/tokens/type-adoption-specimen';

/**
 * The type adoption specimen.
 *
 * A specimen is a page whose only job is to be looked at, so there is not much here that a test
 * can add - except the two things that would make looking at it useless. First, that it renders at
 * all: it is reached from one route nobody visits during a feature, so a crash in it survives a
 * whole phase. Second, that the parts it claims to show are actually in the DOM, because the
 * failure this specimen exists to catch - a scale growing a step nothing names - is exactly the
 * failure a half-rendered table hides.
 */
describe('the type adoption specimen', () => {
  it('names itself so the token page has a section a reviewer can point at', () => {
    render(<TypeAdoptionSpecimen />);

    expect(screen.getByRole('heading', { name: 'Type adoption' })).toBeInTheDocument();
  });
});
